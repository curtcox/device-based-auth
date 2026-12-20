import { randomId } from '../../utils/ids.js';
import { sha256b64u } from '../../../packages/verify/src/jose.js';
import { CLOCK_SKEW, PROOF_MAX_AGE } from '../../../packages/verify/src/credential.js';
import { MESSAGE_REPLAY_TTL } from '../../../packages/verify/src/message.js';
import { periodSeconds, actionNamespace } from '../../../packages/verify/src/grants.js';
import { ACR, loadGates, meetsAcr, meetsPolicy, signInClaims } from '../gates.js';
import { RETRY_AFTER_S, approvalLink, findRequest, gateSignature, hasFactorGates, howPassed, requestKey } from '../gate-requests.js';
import { PAGE } from './shared.js';
import { prepareServiceCircle, serviceCircleKey, visibleServiceCircle } from '../service-circles.js';
import { DAY, MINUTE } from '../../utils/time.js';

/**
 * How long a used proof is remembered: a verifier takes one dated up to CLOCK_SKEW ahead, for
 * PROOF_MAX_AGE + CLOCK_SKEW after that date. The rest covers rounding to seconds.
 */
export const PROOF_MEMORY_S = PROOF_MAX_AGE + 2 * CLOCK_SKEW + 5;

const pad = n => String(n).padStart(15, '0');

/**
 * Online authorization: the account's final checks for one decision, and the decision log.
 * Mixed into AccountDO (account-do.js): `this` is the account's Durable Object.
 */
export class AccountAuthorize {
  /**
   * This object's memory of used proofs starts empty (an eviction, a deploy, a move), but every
   * decision's row keeps a hash of its proof. So for as long as a proof used before the start
   * could still be accepted, the first decision for each credential reads the recent rows back.
   * A read in flight is shared, so two requests racing it are both checked; a failed one throws.
   */
  async recallProofs(cid, now, memory = PROOF_MEMORY_S) {
    // Device messages are accepted for longer than proofs, so they read further back, and only they do.
    if (now - this.startedAt > memory * 1000) { if (memory >= MESSAGE_REPLAY_TTL) this.recalled.clear(); return; }
    const recalled = `${memory}:${cid}`;
    if (!this.recalled.has(recalled)) {
      const since = now - memory * 1000;
      this.recalled.set(recalled, this.storage.list({ prefix: `decision:${cid}:`, start: `decision:${cid}:${pad(since)}` }).then(rows => {
        for (const row of rows.values()) if (row.proof) this.proofs.set(row.proof, Math.max(this.proofs.get(row.proof) ?? 0, Math.floor(row.at / 1000) + memory));
      }));
    }
    try { await this.recalled.get(recalled); } catch (error) { this.recalled.delete(recalled); throw error; }
  }

  /**
   * Final online checks for one decision: revocation, proof replay, gates (step-up is the owner
   * gate) and usage counters. candidates: grant indexes that passed every static check, in order,
   * with their online needs ({ index, uses, step_up, gates, gates_reuse_s, fail_open }).
   */
  async op_authorize({ account = null, cid, jti, status_list, proof_jti, proof_exp, proof_memory, candidates, action, resource, audience, http = null, caller, country, token_namespace = null, gate_policy = null, service_circle, sign_in = null }, now) {
    const nowSeconds = Math.floor(now / 1000);
    for (const [key, exp] of this.proofs) { if (exp > nowSeconds) break; this.proofs.delete(key); }
    // Hashed, because the jti is whatever the device chose and the decision's row keeps it.
    const proof = proof_jti ? (await sha256b64u(proof_jti)).slice(0, 22) : null;
    if (proof) await this.recallProofs(cid, now, proof_memory);
    const message = proof_memory === MESSAGE_REPLAY_TTL;
    let asked = null; let byTimeout = []; let seen = false;
    const decision = await this.tx(async tx => {
      asked = null; byTimeout = [];
      // A pass that AccountDO.tx runs again (after renewing the tally lease) is the same request:
      // forget the proof the earlier pass recorded, or it would look replayed.
      if (seen) { this.proofs.delete(proof); seen = false; }
      const cred = await tx.get(`cred:${cid}`);
      let decision;
      if (!cred) decision = { allow: false, code: 'unknown_credential', reasons: ['unknown_credential'] };
      else if (cred.revoked_at) decision = { allow: false, code: 'revoked', reasons: ['revoked'] };
      // Rotation moves the credential to a new status entry and sets the old one: a version (or an
      // access token) carrying the old entry belongs to the replaced key and is revoked.
      else if (status_list && !sameStatusEntry(cred.status, status_list)) decision = { allow: false, code: 'revoked', reasons: ['revoked'] };
      else if (proof && this.proofs.has(proof)) decision = { allow: false, code: message ? 'replayed_message' : 'replayed_proof', reasons: [message ? 'replayed_message' : 'replayed_proof'] };
      else {
        if (proof) { this.proofs.set(proof, proof_exp); seen = true; }
        const circle = service_circle ? await prepareServiceCircle(tx, service_circle, audience, now) : null;
        if (circle && service_circle.mode === 'enforce') candidates = candidates.map(c => {
          const gates = [...(c.gates || [])];
          if (!gates.some(e => e.any.length === 1 && e.any[0] === service_circle.gate && e.on_timeout !== 'allow')) {
            gates.push({ any: [service_circle.gate], min_wait_s: 15, timeout_s: 300, on_timeout: 'deny' });
          }
          return { ...c, gates, gates_reuse_s: 0, fail_open: false, circle_binding: service_circle.binding };
        });
        const reasons = []; let chosen = null; let needed = null; let denied = null;
        const subject = { cid, action, resource, audience, ...(http ? { http } : {}) };
        for (const candidate of candidates) {
          // Check both before spending either, so a grant that is out of uses does not burn the
          // owner's approval (nor a refusal count as a use).
          let usage = null;
          if (candidate.uses) {
            const counter = usageCounter(cred, candidate.index, token_namespace);
            if (!counter) { reasons.push('invalid_grant'); continue; }
            const per = periodSeconds(candidate.uses.per);
            const start = Number.isFinite(per) ? Math.floor(nowSeconds / per) * per : 0;
            const key = `usage:${counter}:${start}`;
            const used = (await tx.get(key)) || 0;
            if (used >= candidate.uses.count) { reasons.push('usage_limit_reached'); continue; }
            usage = { key, used };
          }
          // Confirmation online: the account's own record (spec/credential.md §9), so "stop
          // trusting this device now" takes effect at once.
          if (candidate.confirmation) {
            if (!cred.confirmed_until) { reasons.push('confirmation_required'); continue; }
            if (cred.confirmed_until <= now) { reasons.push('confirmation_expired'); continue; }
            if (cred.confirmed_by_timeout && candidate.fail_open === false) { reasons.push('confirmation_by_timeout_refused'); continue; }
          }
          // The audience's policy for this action (spec/evaluation.md §3.8), checked here because
          // only the account knows its gates' kinds; it applies to credentials issued before it.
          if (gate_policy?.require && !meetsPolicy(candidate.gates, gate_policy.kinds ?? null, await loadGates(tx, (candidate.gates || []).flatMap(e => e.any)))) { reasons.push('gate_required'); continue; }
          let approval = null;
          if (candidate.gates) {
            const signature = gateSignature(candidate);
            const req = await findRequest(tx, { purpose: 'authorize', ...subject, signature }, now);
            if (req) await this.refreshed(tx, req, now, byTimeout);
            const [waiting, refused] = candidate.step_up ? ['step_up_required', 'step_up_denied'] : ['gate_pending', 'gate_denied'];
            if (req?.outcome === 'deny') { reasons.push(req.entries.some(e => e.by === 'by_timeout_refused') ? 'by_timeout_refused' : refused); denied ||= { candidate, req }; continue; }
            if (req?.outcome !== 'allow') { reasons.push(waiting); needed ||= { candidate, req, signature }; continue; }
            approval = req;
          }
          if (approval) {
            // A spent approval is deleted (the same single write as marking it used); one that
            // covers repeated uses (gates_reuse_s) stays until it runs out.
            if (!approval.reuse_s) await tx.delete(requestKey(approval.id));
          }
          if (usage) await tx.put(usage.key, usage.used + 1);
          chosen = { candidate, approval }; break;
        }
        if (chosen) decision = { allow: true, code: 'ok', grant_index: chosen.candidate.index, reasons: [], ...(chosen.approval ? { gates: howPassed(chosen.approval), by_timeout: chosen.approval.by_timeout } : {}) };
        else if (needed) {
          // Asking again while a request waits reuses it: one request (and one notice) per thing
          // to approve, however often the site retries.
          let req = needed.req;
          if (!req) {
            req = await this.openGateRequest(tx, cred, subject, needed.candidate, now);
            if (req.rate_limited) decision = { allow: false, code: 'gate_rate_limited', reasons: ['gate_rate_limited'] };
            else {
              // A request with no gate left to answer (all deleted) denies at once.
              await this.refreshed(tx, req, now, byTimeout);
              if (req.outcome === 'deny') decision = { allow: false, code: needed.candidate.step_up ? 'step_up_denied' : 'gate_denied', reasons: reasons.map(r => r === 'gate_pending' ? 'gate_denied' : r === 'step_up_required' ? 'step_up_denied' : r), gate_request: { id: req.id } };
              else asked = req;
            }
          }
          if (!decision) {
            const deadline = Math.max(...req.entries.map(e => e.deadline));
            decision = { allow: false, code: needed.candidate.step_up ? 'step_up_required' : 'gate_pending', reasons, gate_request: { id: req.id, retry_after: RETRY_AFTER_S, deadline: Math.ceil(deadline / 1000), ...(account && hasFactorGates(req) ? { approve_url: await approvalLink(this.env, account, req) } : {}) } };
            if (needed.candidate.step_up) decision.step_up = { id: req.id, expires_in: Math.max(1, Math.ceil((deadline - now) / 1000)) };
          }
        } else if (denied) {
          decision = { allow: false, code: reasons.includes('by_timeout_refused') ? 'by_timeout_refused' : denied.candidate.step_up ? 'step_up_denied' : 'gate_denied', reasons, gate_request: { id: denied.req.id } };
        } else decision = { allow: false, code: 'forbidden', reasons: reasons.length ? reasons : ['no_grant_matched'] };
        if (decision.allow && sign_in) {
          // A device's sign-in (api/device-sign-in.js): its code is stored with the decision, so a
          // use or an approval is never spent without one.
          const claims = chosen.approval ? signInClaims(decision.gates, !!decision.by_timeout) : { acr: ACR.session };
          if (meetsAcr(claims.acr, sign_in.acr_values.split(' ').filter(Boolean))) await tx.put(`code:${sign_in.code.id}`, { ...sign_in.code, ...claims, amr: [...new Set([...sign_in.code.amr, ...(claims.amr || [])])], created_at: now });
          else decision = { allow: false, code: 'acr_not_met', reasons: ['acr_not_met'] };
        }
        if (decision.allow && circle) {
          if (circle.create) await tx.put(serviceCircleKey(circle.row.id), circle.row);
          decision.circle_policy = circle.policy; decision.circle_binding = visibleServiceCircle(circle.row);
        }
      }
      // A receiver cannot ask its sender for a fresh message while a gate waits, so a message is
      // used up only by the decision that allows it.
      const spent = !message || decision.allow;
      if (message && !spent && seen) { this.proofs.delete(proof); seen = false; }
      if (cred) await tx.put(`decision:${cid}:${pad(now)}:${randomId('d', 6)}`, { at: now, audience, action, resource: resource ?? null, country: country ?? null, allow: decision.allow, code: decision.code, grant_index: decision.grant_index ?? null, caller, jti, ...(proof && spent ? { proof } : {}), ...(decision.by_timeout ? { by_timeout: true } : {}) });
      const alarm = await tx.getAlarm();
      const wake = asked ? Math.max(...asked.entries.map(e => e.deadline)) + MINUTE : now + DAY;
      if (!alarm || alarm > wake) await tx.setAlarm(wake);
      return decision;
    });
    if (asked) await this.announceGateRequest(asked, now, account);
    if (asked && account) this.deliverAsync(asked, account);
    this.announceTimeouts(byTimeout, now);
    return decision;
  }

  async op_decisions({ cid, limit = PAGE }) {
    const rows = await this.storage.list({ prefix: `decision:${cid}:`, reverse: true, limit: Math.min(limit, 200) });
    // The proof's hash is only for recallProofs.
    return { items: [...rows.values()].map(({ proof: _proof, ...row }) => row) };
  }
}

/**
 * The usage counter ("<cid>:<grant index>") a grant of this credential spends, for online
 * decisions. Two things keep a `limits.uses` from multiplying (task L12):
 * - An access token carries only the grants in its audience's namespace (exchangeToken), so its
 *   grant indexes are mapped back to the credential's; otherwise a token's uses would land on
 *   another grant's counter, or a fresh one.
 * - A delegated grant whose limit came from its parent (`usage_from`, set at issuance) spends the
 *   parent's counter, so a device limited to 3 uses a day cannot delegate itself more.
 * Returns null when the index does not name a grant of the credential.
 * @param {object} cred stored credential record
 * @param {number} index grant index in the presented credential or access token
 * @param {string|null} tokenNamespace the audience namespace when an access token was presented
 * @returns {string|null}
 */
export function usageCounter(cred, index, tokenNamespace = null) {
  const grants = Array.isArray(cred.grants) ? cred.grants : [];
  const own = tokenNamespace === null ? index
    : grants.map((grant, i) => grant.actions.some(a => actionNamespace(a) === tokenNamespace) ? i : -1).filter(i => i >= 0)[index];
  if (!Number.isSafeInteger(own) || own < 0 || own >= grants.length) return null;
  const parentIndex = cred.parent_cid ? cred.usage_from?.[own] : null;
  return Number.isSafeInteger(parentIndex) ? `${cred.parent_cid}:${parentIndex}` : `${cred.cid}:${own}`;
}

/**
 * Does a credential's status_list claim name the record's current entry? Indexes are per shard,
 * so the list URI must match too: a rotated credential can land on the same index in another shard.
 * @param {{ idx: number, uri: string } | undefined} current the record's status
 * @param {{ idx: number, uri: string }} claimed payload.status.status_list
 * @returns {boolean}
 */
export function sameStatusEntry(current, claimed) {
  return !!current && current.idx === claimed?.idx && current.uri === claimed?.uri;
}

import { randomId } from '../../utils/ids.js';
import { sha256b64u } from '../../../packages/verify/src/jose.js';
import { MESSAGE_REPLAY_TTL } from '../../../packages/verify/src/message.js';
import { periodSeconds, actionNamespace } from '../../../packages/verify/src/grants.js';
import { ACR, loadGates, meetsAcr, meetsPolicy, signInClaims } from '../gates.js';
import { RETRY_AFTER_S, approvalLink, findRequest, gateSignature, hasFactorGates, lastDeadline } from '../gate-requests.js';
import { dropRequests, extraProof, keepApprovals, openExtras, payForExtras } from './extra-gates.js';
import { decisionGates, howPassed } from '../how-passed.js';
import { PAGE } from './shared.js';
import { prepareServiceCircle, serviceCircleKey, visibleServiceCircle } from '../service-circles.js';
import { DAY, MINUTE } from '../../utils/time.js';
import { PROOF_MEMORY_S } from '../../utils/limits.js';

const pad = n => String(n).padStart(15, '0');
const deny = (code, reasons = [code]) => ({ allow: false, code, reasons });

// A grant's `step_up` is the owner gate under its older name, with its own codes.
const gateCode = (candidate, state) => candidate.step_up ? (state === 'denied' ? 'step_up_denied' : 'step_up_required') : `gate_${state}`;
const PENDING_TO_DENIED = { gate_pending: 'gate_denied', step_up_required: 'step_up_denied' };

function allow({ candidate, approval, met, extras = [], held = {} }) {
  const gates = approval ? decisionGates(approval, met).map((item, i) => i in held ? { ...item, requirement: { ...item.requirement, extra: held[i] } } : item) : [];
  for (const { req, index } of extras) gates.push(...decisionGates(req).map(item => ({ ...item, requirement: { extra: index } })));
  return { allow: true, code: 'ok', grant_index: candidate.index, reasons: [], ...(gates.length ? { gates, by_timeout: !!approval?.by_timeout } : {}) };
}

/** Why the credential itself may not be used, or null. */
function credentialRefusal(cred, statusList) {
  if (!cred) return deny('unknown_credential');
  // Rotation moves the credential to a new status entry and sets the old one: a version (or an
  // access token) carrying the old entry belongs to the replaced key and is revoked.
  if (cred.revoked_at || (statusList && !sameStatusEntry(cred.status, statusList))) return deny('revoked');
  return null;
}

/** A service circle in force adds its gate to every grant, and forbids reusing an approval. */
function withCircleGate(candidate, { gate, binding }) {
  const gates = [...(candidate.gates || [])];
  if (!gates.some(e => e.any.length === 1 && e.any[0] === gate && e.on_timeout !== 'allow')) {
    gates.push({ any: [gate], min_wait_s: 15, timeout_s: 300, on_timeout: 'deny' });
  }
  return { ...candidate, gates, gates_reuse_s: 0, fail_open: false, circle_binding: binding };
}

/** The candidate's usage counter ({ key, used }), or the `reason` it has none left. */
async function usageLeft(tx, cred, candidate, tokenNamespace, now) {
  const counter = usageCounter(cred, candidate.index, tokenNamespace);
  if (!counter) return { reason: 'invalid_grant' };
  const per = periodSeconds(candidate.uses.per);
  const start = Number.isFinite(per) ? Math.floor(Math.floor(now / 1000) / per) * per : 0;
  const key = `usage:${counter}:${start}`;
  const used = (await tx.get(key)) || 0;
  return used >= candidate.uses.count ? { reason: 'usage_limit_reached' } : { key, used };
}

/**
 * Confirmation online: the account's own record (spec/credential.md §9), so "stop trusting this
 * device now" takes effect at once. Null when confirmed.
 */
function confirmationRefusal(cred, candidate, now) {
  if (!cred.confirmed_until) return 'confirmation_required';
  if (cred.confirmed_until <= now) return 'confirmation_expired';
  return cred.confirmed_by_timeout && candidate.fail_open === false ? 'confirmation_by_timeout_refused' : null;
}

/**
 * A device's sign-in (api/device-sign-in.js): its code is stored with the decision, so a use or an
 * approval is never spent without one.
 */
async function signInWith(tx, { code, acr_values }, { decision, approval }, now) {
  // Tokens are kept and passed on, so they carry the short form.
  const claims = approval ? signInClaims(howPassed(approval), !!approval.by_timeout) : { acr: ACR.session };
  if (!meetsAcr(claims.acr, acr_values.split(' ').filter(Boolean))) return deny('acr_not_met');
  await tx.put(`code:${code.id}`, { ...code, ...claims, amr: [...new Set([...code.amr, ...(claims.amr || [])])], created_at: now });
  return decision;
}

function decisionRow({ audience, action, resource, country, caller, jti }, decision, proof, now) {
  return {
    at: now, audience, action, resource: resource ?? null, country: country ?? null, allow: decision.allow, code: decision.code,
    grant_index: decision.grant_index ?? null, caller, jti, ...(proof ? { proof } : {}), ...(decision.by_timeout ? { by_timeout: true } : {})
  };
}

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
  async op_authorize(request, now) {
    const { account = null, cid, proof_jti, proof_exp, proof_memory } = request;
    const nowSeconds = Math.floor(now / 1000);
    for (const [key, exp] of this.proofs) { if (exp > nowSeconds) break; this.proofs.delete(key); }
    // Hashed, because the jti is whatever the device chose and the decision's row keeps it.
    const proof = proof_jti ? (await sha256b64u(proof_jti)).slice(0, 22) : null;
    if (proof) await this.recallProofs(cid, now, proof_memory);
    const message = proof_memory === MESSAGE_REPLAY_TTL;
    // What the pass that commits leaves to do after it: the gate request to announce, and the
    // requests that were allowed by timeout.
    let after = null; let seen = false;
    const forget = () => { if (seen) this.proofs.delete(proof); seen = false; };
    const decision = await this.tx(async tx => {
      after = { asked: null, extras: [], byTimeout: [] };
      // A pass that AccountDO.tx runs again (after renewing the tally lease) is the same request:
      // forget the proof the earlier pass recorded, or it would look replayed.
      forget();
      const cred = await tx.get(`cred:${cid}`);
      let decision = credentialRefusal(cred, request.status_list);
      if (!decision && proof && this.proofs.has(proof)) decision = deny(message ? 'replayed_message' : 'replayed_proof');
      if (!decision) {
        if (proof) { this.proofs.set(proof, proof_exp); seen = true; }
        decision = await this.decideRequest(tx, cred, request, after, now);
      }
      // A receiver cannot ask its sender for a fresh message while a gate waits, so a message is
      // used up only by the decision that allows it.
      const spent = !message || decision.allow;
      if (!spent) forget();
      if (cred) await tx.put(`decision:${cid}:${pad(now)}:${randomId('d', 6)}`, decisionRow(request, decision, spent ? proof : null, now));
      const alarm = await tx.getAlarm();
      const asked = [after.asked, ...after.extras].filter(Boolean);
      const wake = asked.length ? Math.max(...asked.map(lastDeadline)) + MINUTE : now + DAY;
      if (!alarm || alarm > wake) await tx.setAlarm(wake);
      return decision;
    });
    // The account's own request goes out whether or not the site can pay for what it added.
    const unpaid = after.extras.length ? await payForExtras(this, after.extras, account, now).then(() => null, error => error) : null;
    for (const asked of [after.asked, ...(unpaid ? [] : after.extras)].filter(Boolean)) {
      await this.announceGateRequest(asked, now, account);
      if (account) this.deliverAsync(asked, account);
    }
    this.announceTimeouts(after.byTimeout, now);
    if (unpaid) throw unpaid;
    return decision;
  }

  /** The decision for a live credential and a fresh proof; `after` collects what follows the commit. */
  async decideRequest(tx, cred, request, after, now) {
    const { account, cid, action, resource, audience, http, service_circle, sign_in } = request;
    const circle = service_circle ? await prepareServiceCircle(tx, service_circle, audience, now) : null;
    const candidates = circle && service_circle.mode === 'enforce' ? request.candidates.map(c => withCircleGate(c, service_circle)) : request.candidates;
    const subject = { cid, action, resource, audience, ...(http ? { http } : {}) };
    const attempt = { tx, cred, request, subject, after, now };

    const { chosen, needed, denied, reasons, gate_requirement, missing } = await this.tryCandidates(attempt, candidates);
    let decision;
    if (chosen) decision = allow(chosen);
    else if (needed) decision = await this.askForGates(attempt, needed, reasons, account);
    else if (denied) decision = { ...deny(reasons.includes('by_timeout_refused') ? 'by_timeout_refused' : gateCode(denied.candidate, 'denied'), reasons), gate_request: { id: denied.req.id } };
    else if (missing) decision = { ...deny('extra_gate_missing', reasons), missing };
    else decision = { ...deny('forbidden', reasons.length ? reasons : ['no_grant_matched']), ...(gate_requirement === undefined ? {} : { gate_requirement }) };

    if (decision.allow && sign_in) decision = await signInWith(tx, sign_in, { decision, approval: chosen.approval }, now);
    if (decision.allow && circle) {
      if (circle.create) await tx.put(serviceCircleKey(circle.row.id), circle.row);
      decision.circle_policy = circle.policy; decision.circle_binding = visibleServiceCircle(circle.row);
    }
    return decision;
  }

  /** The first candidate that passes (`chosen`), else the first waiting for gates and the first denied, with every reason. */
  async tryCandidates(attempt, candidates) {
    const reasons = []; let needed = null; let denied = null; let gate_requirement; let missing;
    for (const candidate of candidates) {
      const tried = await this.tryCandidate(attempt, candidate);
      if (!tried.reason) return { chosen: tried, needed, denied, reasons };
      reasons.push(tried.reason);
      gate_requirement ??= tried.gate_requirement; missing ??= tried.missing;
      if (tried.waiting) needed ||= tried;
      if (tried.denied) denied ||= tried;
    }
    return { chosen: null, needed, denied, reasons, gate_requirement, missing };
  }

  /**
   * One candidate grant against the account's records. Passing spends its use and its approval;
   * otherwise `reason` says why not, with the gate request (`req`) it is `waiting` for (none yet
   * when it must be opened) or was `denied` by, and the `extras` the site asked for (extra-gates.js).
   */
  async tryCandidate(attempt, candidate) {
    const { tx, cred, request, now } = attempt;
    // Check both before spending either, so a grant that is out of uses does not burn the
    // owner's approval (nor a refusal count as a use).
    const usage = candidate.uses ? await usageLeft(tx, cred, candidate, request.token_namespace, now) : {};
    if (usage.reason) return { reason: usage.reason };
    const unconfirmed = candidate.confirmation && confirmationRefusal(cred, candidate, now);
    if (unconfirmed) return { reason: unconfirmed };
    // The audience's policy for this action (spec/evaluation.md §3.8), checked here because
    // only the account knows its gates' kinds; it applies to credentials issued before it.
    const policy = request.gate_policy;
    const held = policy?.require ? meetsPolicy(candidate.gates, policy, await loadGates(tx, (candidate.gates || []).flatMap(e => e.any))) : {};
    if (held.unmet !== undefined) return { reason: 'gate_required', gate_requirement: held.unmet };
    const asked = await this.askedGates(attempt, candidate);
    if (asked.reason) return asked;
    // A spent approval is deleted (the same single write as marking it used); one that covers
    // repeated uses (gates_reuse_s) stays until it runs out.
    await dropRequests(tx, [asked.req, ...asked.extras.map(e => e.req)].filter(req => req && !req.reuse_s));
    if (usage.key) await tx.put(usage.key, usage.used + 1);
    return { candidate, approval: asked.req ?? null, met: held.met, extras: asked.extras, held: asked.held };
  }

  /** Where the candidate's own gates (`req`) and the site's `extras` stand; without a `reason` all of them allow. */
  async askedGates(attempt, candidate) {
    const { tx, subject, after, now } = attempt;
    const req = candidate.gates ? await findRequest(tx, { purpose: 'authorize', ...subject, signature: gateSignature(candidate) }, now) : undefined;
    if (req) await this.refreshed(tx, req, now, after.byTimeout);
    if (req?.outcome === 'deny') return { reason: req.entries.some(e => e.by === 'by_timeout_refused') ? 'by_timeout_refused' : gateCode(candidate, 'denied'), denied: true, candidate, req };
    const { extras, held, missing } = await extraProof(this, attempt, candidate);
    const refused = extras.find(e => e.req?.outcome === 'deny');
    if (refused) return { reason: 'gate_denied', denied: true, candidate: { ...candidate, step_up: false }, req: refused.req };
    if (missing.length) return { reason: 'extra_gate_missing', missing };
    const own = !!candidate.gates && req?.outcome !== 'allow';
    if (own) return { reason: gateCode(candidate, 'pending'), waiting: true, candidate, req, extras };
    if (extras.some(e => e.req?.outcome !== 'allow')) return { reason: 'gate_pending', waiting: true, candidate: { ...candidate, step_up: false }, req, extras };
    return { req, extras, held };
  }

  /**
   * The answer while a gate decides. Asking again while a request waits reuses it: one request
   * (and one notice) per thing to approve, however often the site retries.
   */
  async askForGates(attempt, { candidate, req: waiting, extras }, reasons, account) {
    const { tx, cred, subject, after, now } = attempt;
    const opened = await openExtras(this, attempt, extras);
    if (!opened) return deny('gate_rate_limited');
    let req = waiting;
    if (!req && candidate.gates) {
      req = await this.openGateRequest(tx, cred, subject, candidate, now);
      if (req.rate_limited) { await dropRequests(tx, opened); return deny('gate_rate_limited'); }
      // A request with no gate left to answer (all deleted) denies at once.
      await this.refreshed(tx, req, now, after.byTimeout);
      if (req.outcome === 'deny') {
        await dropRequests(tx, opened);
        return { ...deny(gateCode(candidate, 'denied'), reasons.map(r => PENDING_TO_DENIED[r] ?? r)), gate_request: { id: req.id } };
      }
      after.asked = req;
    }
    after.extras = opened;
    const all = [req, ...extras.map(e => e.req)].filter(Boolean);
    if (extras.length) await keepApprovals(tx, all);
    const requests = await Promise.all(all.filter(r => !r.outcome).map(r => this.pendingRequest(r, account)));
    return {
      ...deny(gateCode(candidate, 'pending'), reasons), gate_request: requests[0], ...(extras.length ? { gate_requests: requests } : {}),
      ...(candidate.step_up ? { step_up: { id: req.id, expires_in: Math.max(1, Math.ceil((lastDeadline(req) - now) / 1000)) } } : {})
    };
  }

  /** What the caller needs to wait for a gate request. */
  async pendingRequest(req, account) {
    return { id: req.id, retry_after: RETRY_AFTER_S, deadline: Math.ceil(lastDeadline(req) / 1000), ...(account && hasFactorGates(req) ? { approve_url: await approvalLink(this.env, account, req) } : {}) };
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

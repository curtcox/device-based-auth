import { assert, ApiError } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { isLedgerOnly } from '../../services/first-party.js';
import { noticeText } from '../../services/push.js';
import { OWNER_GATE, FACTOR_KINDS, VENDOR_KINDS, activateGate, createGate, gateKey, loadGates, signInGateLists, visibleGate } from '../gates.js';
import { hasChosenMembers } from '../circle-people.js';
import { checksExpired } from '../identity-checks.js';
import { ownerVoteView } from '../circle-owner-vote.js';
import { GATE_REQUESTS_PER_HOUR, answerRequest, approvalLink, contactedGates, hasFactorGates, newRequest, refreshRequest, liveRequest, requestKey, requestUntil, visibleRequest, withAnswerAs } from '../gate-requests.js';
import { factorView } from '../gate-factors.js';
import { HOUR } from '../../utils/time.js';

/** A request the balance could not pay for: its gates are never contacted. */
function markUnpaid(req) {
  for (const g of req.entries.flatMap(e => e.gates)) if (g.state === 'sent' || g.state === 'failed') g.state = 'unpaid';
  req.unpaid = true;
}

/**
 * Gates (task B7): the gate registry, and the gate requests every gated operation opens, reads
 * and answers (online decisions, sign-ins, confirmations, settings changes). Mixed into AccountDO
 * (account-do.js): `this` is the account's Durable Object.
 */
export class AccountGates {
  /** Bring a request up to date in a transaction: store what changed, audit it if it settled. */
  async refreshed(tx, req, now, byTimeout) {
    const { changed, settled } = await refreshRequest(tx, req, now);
    if (changed) await tx.put(requestKey(req.id), req);
    if (settled) await this.auditSettled(tx, req, now, byTimeout);
    return req;
  }

  /** Every allow by timeout is announced to the owner's browsers (plan §8). */
  announceTimeouts(requests, now) {
    for (const req of requests) this.notify({ title: 'Allowed because nobody answered', body: `${noticeText(req.action, 120)}${req.resource ? ` on ${noticeText(req.resource, 120)}` : ''} at ${noticeText(req.audience)} by ${noticeText(req.device_name) || 'a device'} was allowed because nobody answered in time.`, path: '#approvals', tag: `gate-timeout-${req.id}` }, now);
  }

  /**
   * Open a gate request: rate limit, charge the account (whose gates they are) for each gate
   * contacted, and record it. A request the balance cannot pay for is recorded but not sent, so
   * its entries wait for their timeouts (plan §2, task D13).
   */
  async openGateRequest(tx, cred, subject, candidate, now, rateKey = cred.device_id) {
    const gates = await loadGates(tx, candidate.gates.flatMap(e => e.any));
    const ids = [...gates.keys()];
    // Push fatigue: a device that keeps asking is refused, not left to time out, so flooding
    // cannot be used to force an allow-on-timeout (plan §8).
    const hour = now - HOUR;
    for (const id of ids) {
      const recent = (this.gateRates.get(`${rateKey}:${id}`) || []).filter(at => at > hour);
      if (recent.length >= GATE_REQUESTS_PER_HOUR) return { rate_limited: true };
    }
    for (const id of ids) this.gateRates.set(`${rateKey}:${id}`, [...(this.gateRates.get(`${rateKey}:${id}`) || []).filter(at => at > hour), now]);
    const subscribed = ((await tx.get('push:subs')) || []).length > 0;
    const devices = new Map();
    for (const gate of gates.values()) if (gate.kind === 'dba-device') devices.set(gate.device_id, await tx.get(`device:${gate.device_id}`));
    // Owner, TOTP and security-key gates are reached through the owner's browsers (the notice links
    // to the approval page); a dba-device gate polls, so it is reached unless revoked; a webhook
    // gate is posted to after the decision answers ("sent" until that POST fails); a group gate's
    // members are invited after it too ("failed" when nobody could be).
    const delivery = gate => gate.kind === 'webhook' || gate.kind === 'group' || hasChosenMembers(gate) || VENDOR_KINDS.includes(gate.kind) ? 'sent' : gate.kind === 'dba-device' ? (devices.get(gate.device_id) && !devices.get(gate.device_id).revoked_at ? 'sent' : 'failed') : (subscribed ? 'sent' : 'failed');
    const req = newRequest({ cred, ...subject, candidate, gates, now, delivery });
    const contacted = contactedGates(req);
    if (contacted.length) {
      // Webhook gates cost more (a signed subrequest; plan §9), so each gate is priced by its kind.
      const priceOf = kind => price(kind === 'webhook' ? 'gate_webhook' : VENDOR_KINDS.includes(kind) ? 'gate_vendor' : 'gate');
      // Confirming a credential for tally alone is free, as issuing it was (first-party.js).
      // Gates that reach someone else (a webhook, a vendor, a group) still cost what they cost.
      const free = kind => subject.purpose === 'confirm' && isLedgerOnly(cred.aud) && (kind === undefined || kind === 'owner' || kind === 'dba-device' || FACTOR_KINDS.includes(kind));
      const amount = contacted.reduce((sum, id) => sum + (free(gates.get(id)?.kind) ? 0 : priceOf(gates.get(id)?.kind)), 0);
      if (req.payer) req.owed = amount; // paid by the site that asked for more, once this commits
      else try { await charge(tx, { kind: 'gate', amount, aggregate: true }, now); }
      catch (error) {
        if (!this.softRefusal(error)) throw error;
        markUnpaid(req);
      }
    }
    await tx.put(requestKey(req.id), req);
    return req;
  }

  /** Audit a request that just settled; allows by timeout are also announced (after the response). */
  async auditSettled(tx, req, now, byTimeout) {
    if (req.outcome === 'allow' && req.by_timeout) {
      await this.audit(tx, now, 'gate.allowed_by_timeout', { id: req.id, cid: req.cid, action: req.action, audience: req.audience });
      byTimeout.push(req);
    } else if (req.entries.every(e => e.by !== 'answer') || checksExpired(req)) {
      // Answers are audited when given; a request that settled without one (timeout, deleted gate) here.
      await this.audit(tx, now, req.outcome === 'allow' ? 'gate.allowed' : 'gate.denied', { id: req.id, cid: req.cid, action: req.action, audience: req.audience, by: req.entries.map(e => e.by) });
    }
  }

  /** After an answer, which is audited itself: audit too what silence or an old check decided with it. */
  async auditUnanswered(tx, req, now, byTimeout) {
    if ((req.outcome === 'allow' && req.by_timeout) || checksExpired(req)) await this.auditSettled(tx, req, now, byTimeout);
  }

  /**
   * Tell the gates about a new request: owner, TOTP and security-key gates by Web Push to the
   * owner's browsers (factor gates with a link to the approval page); dba-device gates poll.
   */
  async announceGateRequest(req, now, account) {
    const pushed = req.entries.filter(e => e.gates.some(g => g.state === 'sent' && (g.id === 'owner' || FACTOR_KINDS.includes(g.kind) || g.owner_votes)));
    if (req.unpaid || !pushed.length) return;
    const wait = Math.max(...pushed.map(e => e.timeout_s));
    const minutes = Math.round(wait / 60);
    const link = account && hasFactorGates(req) ? await approvalLink(this.env, account, req) : null;
    this.notify({ title: 'Approval needed', body: `${noticeText(req.device_name) || 'A device'} asks to ${noticeText(req.action, 120)}${req.resource ? ` on ${noticeText(req.resource, 120)}` : ''} at ${noticeText(req.audience)}. Approve or deny within ${minutes >= 1 ? `${minutes} minute${minutes === 1 ? '' : 's'}` : `${wait} seconds`}.`, ...(link ? { url: link } : { path: '#approvals' }), tag: `gate-${req.id}` }, now);
  }

  /** Step-up requests: gate requests the owner gate can still answer (or approved), in the old shape. */
  async op_list_step_ups(_args, now) {
    const items = [];
    for (const req of await this.liveRequests(now)) {
      const owner = req.entries.find(e => e.gates.some(g => g.id === 'owner'));
      if (!owner || req.outcome === 'deny' || (!req.outcome && owner.outcome)) continue;
      items.push({ id: req.id, cid: req.cid, device_id: req.device_id, device_name: req.device_name, action: req.action, resource: req.resource, audience: req.audience, requested_at: req.created_at, expires_at: owner.deadline, ...(req.outcome === 'allow' ? { approved_at: req.settled_at, approved_until: req.approved_until } : {}) });
    }
    return { items };
  }

  /** Every gate request whose time is not over, brought up to date (deadlines, deleted gates). */
  async liveRequests(now) {
    const byTimeout = [];
    const live = await this.tx(async tx => {
      byTimeout.length = 0;
      const rows = [];
      for (const req of (await tx.list({ prefix: 'gatereq:' })).values()) {
        if (requestUntil(req) <= now) continue;
        rows.push(await this.refreshed(tx, req, now, byTimeout));
      }
      return rows;
    });
    this.announceTimeouts(byTimeout, now);
    return live;
  }

  /** Approve or deny a step-up request: an answer from the owner gate (404 once it is not waiting). */
  async op_decide_step_up({ id, approve, approver_device }, now) {
    try {
      const req = await this.op_answer_gate_request({ id, gate: 'owner', decision: approve ? 'allow' : 'deny', answerer: { kind: 'owner', device_id: approver_device ?? null } }, now);
      return { id, approved_at: approve ? now : undefined, denied_at: approve ? undefined : now, status: req.status };
    } catch (error) {
      if (['request_settled', 'expired', 'not_a_gate'].includes(error.code)) throw new ApiError(404, 'not_found', 'Approval request not found or expired');
      throw error;
    }
  }

  // ---- Gate registry and requests (task B7) -----------------------------------

  async op_list_gates() {
    const rows = await this.storage.list({ prefix: 'gate:' });
    return { items: [OWNER_GATE, ...[...rows.values()].map(visibleGate)] };
  }

  /** `delayed` ({ cid, device_id }): a first passkey asked for without a recent sign-in (first-passkey.js). */
  async op_create_gate({ input, account, delayed = null, change_id = null }, now) {
    const { gate, setup, existing } = await this.tx(async tx => {
      // An approved change carried out twice (its first caller died part way) adds one gate.
      const same = change_id && [...(await tx.list({ prefix: 'gate:' })).values()].find(g => g.change_id === change_id);
      if (same) return { gate: same, existing: true };
      if (delayed) {
        await this.assertNoOtherWay(tx, delayed);
        await this.dropUnfinishedFirstPasskeys(tx);
      }
      const created = await createGate(tx, input, now, { env: this.env, account });
      if (delayed) {
        created.gate.delayed = { cid: delayed.cid, device_id: delayed.device_id };
        await tx.put(gateKey(created.gate.id), created.gate);
      }
      if (change_id) { created.gate.change_id = change_id; await tx.put(gateKey(created.gate.id), created.gate); }
      await this.audit(tx, now, 'gate.created', { id: created.gate.id, kind: created.gate.kind, ...(created.gate.device_id ? { device_id: created.gate.device_id } : {}), ...(created.gate.url ? { url: created.gate.url } : {}), ...(created.gate.kind === 'group' ? { provider: created.gate.provider, org: created.gate.org, group: created.gate.group, n: created.gate.n } : {}) }, { security: created.gate.state === 'active' });
      return created;
    });
    if (gate.state === 'active' && !existing) await this.announceGate(gate, now);
    return { ...visibleGate(gate), ...(setup ? { setup } : {}) };
  }

  /**
   * Finish setting up a TOTP or security-key gate. `stale_cid`: the caller has no recent sign-in,
   * so it may finish only the delayed first passkey it asked for itself.
   */
  async op_activate_gate({ id, body, account, stale_cid = null }, now) {
    const gate = await this.tx(async tx => {
      if (stale_cid) {
        const mine = (await tx.get(gateKey(id)))?.delayed;
        assert(mine?.cid === stale_cid, 'needs_recent_sign_in', 'Finishing this gate needs a recent sign-in', 403);
      }
      const done = await activateGate(tx, id, body, now, { env: this.env, account });
      if (done.delayed) {
        // Checked again: another way in may have been set up since it was asked for.
        await this.assertNoOtherWay(tx, done.delayed, id);
        const waiting = await this.holdFirstPasskey(tx, done, now);
        await this.audit(tx, now, 'gate.waiting', { id, kind: done.kind, active_at: waiting.active_at });
        return waiting;
      }
      await this.audit(tx, now, 'gate.activated', { id, kind: done.kind });
      return done;
    });
    if (gate.state === 'waiting') await this.announceFirstPasskey(gate, now);
    else await this.announceGate(gate, now);
    return visibleGate(gate);
  }

  /** Gate changes are announced at once, like dba:* issuance (plan §8). */
  async announceGate(gate, now) {
    await this.alert({ title: 'Gate added', body: `“${noticeText(gate.label)}” (${gate.kind}) can now approve or refuse requests for your account.`, path: '#gates', tag: `gate-added-${gate.id}` }, now);
  }

  /** A request as the approval page shows it, with what it needs to offer factors. */
  async op_link_gate_request({ id }, now) {
    const byTimeout = [];
    const view = await this.tx(async tx => {
      byTimeout.length = 0;
      const req = await tx.get(requestKey(id));
      assert(req && requestUntil(req) > now, 'not_found', 'This request is over (answered, or its time ran out)', 404);
      await this.refreshed(tx, req, now, byTimeout);
      return { ...visibleRequest(req, now), factors: await factorView(tx, req, this.env) };
    });
    this.announceTimeouts(byTimeout, now);
    return view;
  }

  /** Delete a gate. Requests waiting on it can no longer pass through it (nothing to time out). */
  async op_delete_gate({ id, stale = false }, now) {
    const gate = await this.tx(async tx => {
      const found = await tx.get(gateKey(id));
      assert(found, 'not_found', 'Gate not found', 404);
      // Cancelling a passkey that has not started only protects, so any dashboard sign-in may.
      assert(!stale || found.state === 'waiting', 'needs_recent_sign_in', 'Deleting this gate needs a recent sign-in', 403);
      await this.forgetFirstPasskey(tx, id);
      assert(!hasChosenMembers(found) || found.state !== 'active', 'circle_change_required', 'An active circle can only be removed through its announced weakening delay', 409);
      // A gate that sign-in gates name stays until they stop naming it: removing it from them is a
      // loosening its own approval guards, and deleting it first would leave entries nothing can
      // ever approve (^deleted-gate-lockout).
      const named = signInGateLists(await tx.get('signin_gates')).filter(([, entries]) => entries.some(e => e.any.includes(id))).map(([name]) => name);
      assert(!named.length, 'gate_in_sign_in_gates', `Your sign-in gates name this gate (${named.join(', ')}): remove it from them first, then delete it`, 409, { lists: named });
      await tx.delete(gateKey(id));
      await tx.delete(`addrcache:${id}`);
      await this.audit(tx, now, 'gate.deleted', { id, kind: found.kind });
      return found;
    });
    if (gate.state === 'waiting') await this.alert({ title: 'Passkey cancelled', body: `“${noticeText(gate.label)}” will not start.`, path: '#gates', tag: `first-passkey-${id}` }, now);
    else await this.alert({ title: 'Gate removed', body: `“${noticeText(gate.label)}” no longer approves requests. Grants that named only this gate now deny.`, path: '#gates', tag: `gate-removed-${id}` }, now);
    return { ...visibleGate(gate), deleted: true };
  }

  /**
   * Gate requests still waiting or approved. `device_id` limits the list to requests one of that
   * device's dba-device gates can answer (what the device itself may see).
   */
  async op_list_gate_requests({ device_id, account }, now) {
    const gates = device_id ? new Set([...(await this.storage.list({ prefix: 'gate:' })).values()].filter(g => g.kind === 'dba-device' && g.device_id === device_id).map(g => g.id)) : null;
    const live = await this.liveRequests(now);
    // A device is also told which of its gates may answer each entry still waiting (answer_as),
    // so a CLI or app can answer without reading the gate registry (which needs gates:read).
    if (gates) return { items: live.filter(req => req.entries.some(e => e.gates.some(g => gates.has(g.id)))).map(req => withAnswerAs(visibleRequest(req, now), gates)) };
    // The owner's dashboard links each waiting request that a code or security key answers to its
    // approval page (the owner's session cannot stand in for the factor, plan §4.3).
    return { items: await Promise.all(live.map(async req => ({ ...await this.ownersView(this.storage, req, now), ...(account && !req.outcome && hasFactorGates(req) ? { approve_url: await approvalLink(this.env, account, req) } : {}) }))) };
  }

  /** A request as its account's owner sees it: with what their own vote is signed over, where it counts. */
  async ownersView(storage, req, now) {
    const factors = await ownerVoteView(storage, req, this.env);
    return { ...visibleRequest(req, now), ...(factors ? { factors } : {}) };
  }

  async op_get_gate_request({ id, device_id }, now) {
    const byTimeout = [];
    const found = await this.tx(async tx => {
      byTimeout.length = 0;
      const req = await liveRequest(tx, id, now);
      if (!device_id) return this.ownersView(tx, await this.refreshed(tx, req, now, byTimeout), now);
      const ids = req.entries.flatMap(e => e.gates.map(g => g.id)).filter(g => g !== 'owner');
      const mine = new Set([...(await loadGates(tx, ids)).values()].filter(g => g.kind === 'dba-device' && g.device_id === device_id).map(g => g.id));
      assert(mine.size || req.device_id === device_id, 'not_found', 'Gate request not found or expired', 404);
      return withAnswerAs(visibleRequest(await this.refreshed(tx, req, now, byTimeout), now), mine);
    });
    this.announceTimeouts(byTimeout, now);
    return found;
  }

  /** A device's own request, made with credential `cid` (frame 1.4 gate_status). */
  async op_get_own_gate_request({ id, device_id, cid }, now) {
    const byTimeout = [];
    const found = await this.tx(async tx => {
      byTimeout.length = 0;
      const req = await tx.get(requestKey(id));
      assert(req && requestUntil(req) > now && req.purpose === 'authorize' && req.device_id === device_id && req.cid === cid, 'not_found', 'Gate request not found or expired', 404);
      return visibleRequest(await this.refreshed(tx, req, now, byTimeout), now);
    });
    this.announceTimeouts(byTimeout, now);
    return found;
  }

  /**
   * The asking device withdraws its own request while it still waits (frame 1.4 cancel_gate). The
   * row goes: approvers' links then find nothing, and asking again opens a new request (counted
   * against GATE_REQUESTS_PER_HOUR like any other). A settled request is not withdrawn.
   */
  async op_cancel_gate_request({ id, device_id, cid }, now) {
    return this.tx(async tx => {
      const req = await tx.get(requestKey(id));
      assert(req && requestUntil(req) > now && req.purpose === 'authorize' && req.device_id === device_id && req.cid === cid, 'not_found', 'Gate request not found or expired', 404);
      await refreshRequest(tx, req, now);
      assert(!req.outcome, 'request_settled', `This request has already been ${req.outcome === 'allow' ? 'allowed' : 'denied'}`, 409);
      await tx.delete(requestKey(id));
      await this.audit(tx, now, 'gate.withdrawn', { id, cid, action: req.action, audience: req.audience, by: device_id });
      return { id, status: 'withdrawn' };
    });
  }

  async op_answer_gate_request({ id, entry, gate, decision, answerer, proof, account }, now) {
    const byTimeout = [];
    const req = await this.tx(async tx => {
      byTimeout.length = 0;
      const found = await liveRequest(tx, id, now);
      await answerRequest(tx, found, { entry, gate, decision, answerer, proof }, now, { env: this.env, account, failures: this.factorFailures });
      await this.audit(tx, now, decision === 'allow' ? 'gate.approved' : 'gate.refused', { id, gate, cid: found.cid, action: found.action, audience: found.audience, by: answerer.device_id ?? 'session' });
      if (found.change && found.outcome) await this.changeAnswered(tx, found, now);
      // This answer may finish a request whose other entries passed by timeout.
      await this.auditUnanswered(tx, found, now, byTimeout);
      return found;
    });
    this.announceTimeouts(byTimeout, now);
    return visibleRequest(req, now);
  }
}

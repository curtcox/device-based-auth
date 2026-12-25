import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { charge } from '../ledger.js';
import { noticeText } from '../../services/push.js';
import { FACTOR_KINDS } from '../gates.js';
import { approvalLink, gateSignature, hasFactorGates, requestKey, visibleRequest } from '../gate-requests.js';
import { reverifyGates } from './reverify.js';
import { EXPIRED_VISIBLE_MS, scheduleCompaction, spendWithin } from './shared.js';
import { HOUR, MINUTE } from '../../utils/time.js';
import { CHANGE_LIMITS } from '../../utils/limits.js';
import { dashboardLink } from '../../utils/dashboard-link.js';

/** Waiting changes one credential may have at once, and what it may ask for in an hour. */
// How long one attempt to carry an approved change out may take before another may start.
const APPLY_LEASE_MS = MINUTE;
const PREFIX = 'chreq:';
const changeKey = id => `${PREFIX}${id}`;
/** The changes that make a secret, handed to the asker once: what it is called, and its audit entry. */
const SECRETS = Object.freeze({
  key_create: { name: 'key', field: 'key_id', audit: 'key.collected' },
  enrollment_token_create: { name: 'enrollment token', field: 'token_id', audit: 'enrollment_token.collected' }
});

/** A change that has ended stays visible this long, so a caller that comes back learns how. */
export const changeDropAt = row => row.expires_at + EXPIRED_VISIBLE_MS;

/** pending | approved | applying | applied | denied | failed | expired, as of now. */
const statusOf = (row, now) => ['pending', 'approved'].includes(row.status) && row.expires_at <= now ? 'expired' : row.status;

function visibleChange(row, now) {
  const { kind, id, name, device_id } = row.requester;
  return {
    id: row.id, kind: row.kind, params: row.params, summary: row.summary, digest: row.digest, status: statusOf(row, now),
    requester: { kind, id, name, ...(device_id ? { device_id } : {}) }, created_at: row.created_at, expires_at: row.expires_at,
    ...(row.decided_at ? { decided_at: row.decided_at, decided_by: row.decided_by } : {}),
    ...(row.result ? { result: row.result } : {}), ...(row.sealed ? { collect: `/api/v1/change-requests/${row.id}/collect` } : {}), ...(row.error ? { error: row.error } : {})
  };
}

/** Did this caller ask for the change? The same device may come back with a newer credential. */
const asked = (row, requester) => requester.id === row.requester.id || (!!requester.device_id && requester.device_id === row.requester.device_id);

/**
 * Changes a caller without a dashboard asks the owner to approve (todo/owner_requests.md,
 * ^owner-approved-changes): one `chreq:<id>` row per exact change. The approval names the digest
 * of that change and is used once. Mixed into AccountDO (account-do.js).
 */
export class AccountChangeRequests {
  /** Record a change (checked by api/change-requests.js) and ask the gates that can confirm the owner. */
  async op_change_request({ change, requester, wait_seconds, price, spend_cap = null, dashboard_only = false, account }, now) {
    let gateRequest = null;
    const row = await this.tx(async tx => {
      gateRequest = null;
      const mine = [...(await tx.list({ prefix: PREFIX })).values()].filter(r => asked(r, requester));
      assert(mine.filter(r => statusOf(r, now) === 'pending').length < CHANGE_LIMITS.pending, 'too_many_change_requests', `This credential already has ${CHANGE_LIMITS.pending} changes waiting for the owner; wait for an answer first`, 429);
      assert(mine.filter(r => r.created_at > now - HOUR).length < CHANGE_LIMITS.perHour, 'too_many_change_requests', `This credential asked for ${CHANGE_LIMITS.perHour} changes in the last hour; try again later`, 429);
      const id = randomId('chg', 16);
      const spent = spend_cap ? await spendWithin(tx, spend_cap, 'audience_spend', price, now) : null;
      const paid = await charge(tx, { id: `change-${id}`, kind: 'change_request', amount: price, detail: { change: id, kind: change.kind } }, now);
      await spent?.(paid.charged);
      const made = { id, ...change, requester, spend_cap, status: 'pending', created_at: now, expires_at: now + wait_seconds * 1000, charged: paid.charged };
      // The gates that can stand in for a recent sign-in, never the device that asks.
      const gates = dashboard_only ? [] : reverifyGates(await tx.list({ prefix: 'gate:' }), requester.device_id ?? null);
      if (gates.length) {
        const candidate = { gates: [{ any: gates.map(g => g.id).sort(), timeout_s: wait_seconds, on_timeout: 'deny' }], fail_open: false };
        const subject = { purpose: 'change', action: change.kind, resource: change.summary, audience: 'devicebasedauth.org', requester: `change:${id}`, signature: gateSignature(candidate), change: { id, kind: change.kind, summary: change.summary, digest: change.digest } };
        const req = await this.openGateRequest(tx, { device_id: requester.device_id ?? null, device: { name: requester.name } }, subject, candidate, now, `change:${requester.id}`);
        assert(!req.rate_limited, 'too_many_change_requests', 'This credential asked the owner\'s gates too often in the last hour; try again later', 429);
        made.gate_request = req.id;
        gateRequest = req;
      }
      await tx.put(changeKey(id), made);
      await this.audit(tx, now, 'change.requested', { id, kind: change.kind, digest: change.digest, requester: requester.id });
      await scheduleCompaction(tx, now);
      return made;
    });
    if (gateRequest?.entries.some(e => e.gates.some(g => g.state === 'sent' && FACTOR_KINDS.includes(g.kind)))) await this.announceGateRequest(gateRequest, now, account);
    else this.notify({ title: 'Change waiting for you', body: `${noticeText(requester.name) || 'A credential'} asks: ${noticeText(change.summary, 160)}. Approve it only if you expected it.`, path: '#approvals', tag: `change-${row.id}` }, now);
    return {
      ...visibleChange(row, now), charged: row.charged, approve_url: dashboardLink(this.env, '#approvals', account),
      ...(gateRequest ? { gate_request: { ...visibleRequest(gateRequest, now), ...(hasFactorGates(gateRequest) ? { approve_url: await approvalLink(this.env, account, gateRequest) } : {}) } } : {})
    };
  }

  /** One change; `requester` limits it to the caller that asked. */
  async op_get_change_request({ id, requester = null }, now) {
    const row = await this.storage.get(changeKey(id));
    assert(row && (!requester || asked(row, requester)), 'not_found', 'Change request not found', 404);
    const change = visibleChange(row, now);
    // A passkey gate is pending until it is registered: say how it is now, so a caller can poll.
    if (row.kind === 'gate_add' && row.result?.id) change.result = { ...row.result, state: (await this.storage.get(`gate:${row.result.id}`))?.state ?? 'deleted' };
    return change;
  }

  async op_list_change_requests({ requester = null }, now) {
    const rows = [...(await this.storage.list({ prefix: PREFIX })).values()].filter(r => !requester || asked(r, requester));
    return { items: rows.sort((a, b) => b.created_at - a.created_at).slice(0, 50).map(r => visibleChange(r, now)) };
  }

  /** Settle a waiting change inside a transaction; `by` says who decided. */
  async settleChange(tx, row, decision, by, now) {
    Object.assign(row, { status: decision === 'allow' ? 'approved' : 'denied', decided_at: now, decided_by: by });
    await tx.put(changeKey(row.id), row);
    await this.audit(tx, now, decision === 'allow' ? 'change.approved' : 'change.denied', { id: row.id, kind: row.kind, digest: row.digest, requester: row.requester.id, by });
  }

  /** A gate answered: its request carries the change it is about (op_answer_gate_request). */
  async changeAnswered(tx, req, now) {
    const row = await tx.get(changeKey(req.change.id));
    if (!row || statusOf(row, now) !== 'pending' || row.digest !== req.change.digest) return;
    await this.settleChange(tx, row, req.outcome, req.entries.map(e => e.answer?.gate).find(Boolean) ?? 'gate', now);
  }

  /**
   * The owner decides from a dashboard session (the Worker checked the recent sign-in). `digest`
   * is the change the page showed; `device_id` is the dashboard device, which may not be the asker.
   */
  async op_decide_change_request({ id, digest, approve, device_id = null }, now) {
    return this.tx(async tx => {
      const row = await tx.get(changeKey(id));
      assert(row, 'not_found', 'Change request not found', 404);
      assert(!approve || !device_id || device_id !== row.requester.device_id, 'own_change_request', 'The device that asked for a change cannot approve it: use another browser or device', 403);
      const status = statusOf(row, now);
      assert(status !== 'expired', 'expired', 'This change request has expired; ask for the change again', 410);
      assert(status === 'pending', 'request_settled', `This change has already been ${status === 'denied' ? 'denied' : 'approved'}`, 409);
      assert(digest === row.digest, 'change_mismatch', 'That digest is not this change; read the change again before deciding', 409);
      await this.settleChange(tx, row, approve ? 'allow' : 'deny', device_id ?? 'session', now);
      if (row.gate_request) await tx.delete(requestKey(row.gate_request));
      return visibleChange(row, now);
    });
  }

  /**
   * Take an approved change to carry it out: at most one caller gets it. A caller that died part
   * way leaves it to the next after a minute, so each kind's apply must be safe to run again.
   * A requester revoked since it asked no longer gets what it asked for.
   */
  async op_claim_change_request({ id }, now) {
    return this.tx(async tx => {
      const row = await tx.get(changeKey(id));
      assert(row, 'not_found', 'Change request not found', 404);
      const stalled = row.status === 'applying' && row.lease_until <= now;
      if (statusOf(row, now) !== 'approved' && !stalled) return { claimed: false };
      const { kind, id: caller } = row.requester;
      const credential = await tx.get(`${kind === 'key' ? 'key' : 'cred'}:${caller}`);
      const live = credential && !credential.revoked_at && (kind === 'key' || credential.exp * 1000 > now);
      if (!live) {
        Object.assign(row, { status: 'failed', error: { code: 'requester_revoked', message: 'The credential that asked for this change was revoked or has expired' } });
        await tx.put(changeKey(id), row);
        await this.audit(tx, now, 'change.failed', { id, kind: row.kind, requester: caller, code: 'requester_revoked' });
        return { claimed: false };
      }
      Object.assign(row, { status: 'applying', lease_until: now + APPLY_LEASE_MS });
      await tx.put(changeKey(id), row);
      return { claimed: true, change: { id, kind: row.kind, params: row.params, digest: row.digest, summary: row.summary }, requester: row.requester, spend_cap: row.spend_cap };
    });
  }

  /** Hand over the secret a change made, sealed to the asker's key, and forget it. */
  async op_collect_change_secret({ id, requester }, now) {
    return this.tx(async tx => {
      const row = await tx.get(changeKey(id));
      assert(row && asked(row, requester), 'not_found', 'Change request not found', 404);
      const made = row.status === 'applied' ? SECRETS[row.kind] : null;
      assert(made, 'nothing_to_collect', `This change has no secret to collect (it is ${statusOf(row, now)})`, 409);
      assert(row.sealed, 'already_collected', `The secret of ${row.result.id} was already collected. If you do not have it, revoke that ${made.name} and ask for another`, 410);
      const sealed_secret = row.sealed; delete row.sealed;
      await tx.put(changeKey(id), row);
      await this.audit(tx, now, made.audit, { [made.field]: row.result.id, requester: requester.id });
      return { id: row.id, [made.field]: row.result.id, sealed_secret };
    });
  }

  /** Record how carrying it out went, and tell the owner, naming who asked. */
  async op_finish_change_request({ id, result = null, sealed = null, error = null }, now) {
    const row = await this.tx(async tx => {
      const found = await tx.get(changeKey(id));
      assert(found?.status === 'applying', 'request_settled', 'This change is not being applied', 409);
      delete found.lease_until;
      Object.assign(found, error ? { status: 'failed', error } : { status: 'applied', applied_at: now, result, ...(sealed ? { sealed } : {}) });
      await tx.put(changeKey(id), found);
      await this.audit(tx, now, error ? 'change.failed' : 'change.applied', { id, kind: found.kind, digest: found.digest, requester: found.requester.id, ...(error ? { code: error.code } : {}) });
      return found;
    });
    if (!error) await this.alert({ title: 'Change made for a credential', body: `${noticeText(row.requester.name) || 'A credential'} (${row.requester.id}) asked, and you approved: ${noticeText(row.summary, 160)}.`, path: '#approvals', tag: `change-${id}` }, now);
    return visibleChange(row, now);
  }
}

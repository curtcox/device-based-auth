import { assert } from '../../utils/errors.js';
import { randomId, derivedId } from '../../utils/ids.js';
import { sha256b64u } from '../../../packages/verify/src/jose.js';
import { rpc } from '../../utils/rpc.js';
import { price } from '../../utils/pricing.js';
import { charge } from '../ledger.js';
import { signInGateLists } from '../gates.js';
import { hasChosenMembers } from '../circle-people.js';
import { circleConsentKey, circleSettings, CIRCLE_LIMITS } from '../circle-gates.js';
import { applyDueCircleChange, cleanCircleChange, circleChangeKey, circleNoticeKey, circleRecipients, visibleCircleChange, NOTICE_ATTEMPTS, NOTICE_RETRY_MS } from '../circle-policy.js';
import { DAY, DAY_SECONDS } from '../../utils/time.js';

/** Changes kept for an account, over all its circles. */
const CIRCLE_CHANGES_KEPT = 32;

const key = id => `gate:${id}`;
const cost = count => price('trust_change') + count * price('group_invite');
const operationKey = value => typeof value === 'string' && /^[\x21-\x7e]{1,128}$/.test(value);

/** B19: announcement storage is acknowledged; Web Push is supplementary, never proof of receipt. */
export class AccountCircleChanges {
  async op_circle_change_quote({ id }, now) {
    return this.tx(async tx => {
      const gate = await this.circleForChange(tx, id, now);
      const recipients = circleRecipients(gate);
      return { version: gate.policy_version ?? 1, recipients: recipients.length, price_microdollars: cost(recipients.length), notice_attempts: NOTICE_ATTEMPTS, weakening_wait_s: CIRCLE_LIMITS.weakeningMs / 1000 };
    });
  }

  async circleForChange(tx, id, now) {
    const gate = await applyDueCircleChange(tx, await tx.get(key(id)), now);
    assert(hasChosenMembers(gate) && gate.state === 'active', 'not_found', 'Active circle not found', 404);
    return gate;
  }

  /** Make room for one more change: the oldest finished ones go. One still running is never dropped, whichever circle it is of. */
  async trimCircleChanges(tx) {
    const history = [...await tx.list({ prefix: 'circle-change:' })].sort((a, b) => a[1].requested_at - b[1].requested_at);
    const over = history.length - (CIRCLE_CHANGES_KEPT - 1);
    if (over <= 0) return;
    const finished = history.filter(([, row]) => ['applied', 'cancelled'].includes(row.status) && !row.next_attempt);
    assert(finished.length >= over, 'circle_change_limit', 'Circle change history is full', 409);
    for (const [old] of finished.slice(0, over)) await tx.delete(old);
  }

  async op_circle_change({ id, body, operation }, now) {
    assert(operationKey(operation), 'idempotency_required', 'Send an Idempotency-Key of at most 128 visible ASCII characters');
    const receiptId = await derivedId('circle-change', id, operation);
    assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_change', 'Send a circle change');
    const intent = await sha256b64u(JSON.stringify(body));
    const result = await this.tx(async tx => {
      const receipt = await tx.get(`receipt:${receiptId}`);
      if (receipt) {
        assert(receipt.circle_intent === intent, 'idempotency_conflict', 'Change key reused with different settings', 409);
        const row = await tx.get(circleChangeKey(receipt.circle_change));
        assert(row, 'change_expired', 'This change has left the retained history; use a new key', 409);
        return { ...visibleCircleChange(row), cost_microdollars: 0 };
      }
      const gate = await this.circleForChange(tx, id, now);
      assert(!gate.pending_change && !gate.pending_notice, 'circle_change_pending', 'Finish or cancel the current announced change first', 409);
      assert(body.version === (gate.policy_version ?? 1), 'stale_circle', 'Circle changed; read it and review a fresh quote', 409);
      const { change, weakening } = cleanCircleChange(body, gate, { signsIn: signInGateLists(await tx.get('signin_gates')).some(([, entries]) => entries.some(e => e.any.includes(id))) });
      if (change.detach_service) {
        const binding = await tx.get(`service-circle:${change.detach_service}`);
        assert(binding?.gate === id && binding.state === 'active', 'not_found', 'Active service binding not found', 404);
        change.detach_service = { id: binding.id, audience: binding.audience, service_account: binding.service_account };
      }
      const targets = circleRecipients(gate).map(account => ({ account, state: 'pending' }));
      const amount = cost(targets.length);
      assert(Number.isSafeInteger(body.max_cost_microdollars) && body.max_cost_microdollars >= amount, 'price_changed', 'Review the current circle-change quote', 409, { price_microdollars: amount });
      await this.trimCircleChanges(tx);
      const row = { id: randomId('cchg', 16), gate: id, version: gate.policy_version ?? 1, change, weakening,
        status: weakening ? 'announcing' : 'waiting', requested_at: now, targets, attempts: 0, next_attempt: now,
        ...(weakening ? {} : { effective_at: now }) };
      await charge(tx, { id: receiptId, kind: 'trust_change', amount: price('trust_change'), receipt: { circle_intent: intent, circle_change: row.id } }, now);
      if (targets.length) await charge(tx, { kind: 'group_invite', amount: targets.length * price('group_invite'), aggregate: true, detail: { circle_change: row.id, notices: targets.length } }, now);
      gate.pending_change = row.id; gate.pending_notice = row.id;
      await tx.put(key(id), gate); await tx.put(circleChangeKey(row.id), row);
      await applyDueCircleChange(tx, gate, now); // Strengthening is immediate, independent of delivery.
      await this.audit(tx, now, 'circle.change_requested', { gate: id, change: row.id, weakening, policy: change });
      await this.scheduleWake(tx, now + 1);
      return { ...visibleCircleChange(await tx.get(circleChangeKey(row.id))), cost_microdollars: amount };
    });
    this.background(this.deliverCircleChanges(Date.now()));
    return result;
  }

  async op_circle_change_cancel({ id, change }, now) {
    return this.tx(async tx => {
      const gate = await this.circleForChange(tx, id, now);
      const row = await tx.get(circleChangeKey(change));
      assert(row?.gate === id, 'not_found', 'Circle change not found', 404);
      if (row.status === 'cancelled') return visibleCircleChange(row);
      assert(row.status === 'announcing' || row.status === 'waiting', 'change_applied', 'This change already took effect', 409);
      row.status = 'cancelled'; row.cancelled_at = now; row.next_attempt = null;
      delete gate.pending_change; if (gate.pending_notice === row.id) delete gate.pending_notice;
      await tx.put(key(id), gate); await tx.put(circleChangeKey(row.id), row);
      await this.audit(tx, now, 'circle.change_cancelled', { gate: id, change });
      return visibleCircleChange(row);
    });
  }

  async op_circle_change_status({ id, change, member }, now) {
    return this.tx(async tx => {
      const gate = await applyDueCircleChange(tx, await tx.get(key(id)), now);
      const row = await tx.get(circleChangeKey(change));
      assert(hasChosenMembers(gate) && row?.gate === id, 'not_found', 'Circle change not found', 404);
      // Former recipients may read the outcome of the notice they already received, without roster or action details.
      if (member) assert(row.targets.some(t => t.account === member), 'not_found', 'Notice not found', 404);
      return visibleCircleChange(row, !!member);
    });
  }

  async op_circle_notice_known({ owner, gate, change }) {
    const row = await this.storage.get(circleNoticeKey(owner, change));
    assert(row?.gate === gate, 'not_found', 'Notice not found', 404);
    return { ok: true };
  }

  async op_circle_notices(_args, now) {
    const items = [];
    for (const [k, row] of await this.storage.list({ prefix: 'circle-notice:' })) {
      if (row.created_at <= now - 30 * DAY) await this.storage.delete(k); else items.push(row);
    }
    return { items: items.sort((a, b) => b.created_at - a.created_at) };
  }

  async op_circle_notice({ owner, gate, change, summary }, now) {
    const result = await this.tx(async tx => {
      const noticeKey = circleNoticeKey(owner, change);
      if (await tx.get(noticeKey)) return { stored: true }; // A retry neither duplicates nor extends the wait.
      const consent = await tx.get(circleConsentKey(owner, gate));
      if (!consent?.sharing || consent.owner_blocked) return { stopped: true };
      const rows = [...await tx.list({ prefix: 'circle-notice:' })].sort((a, b) => a[1].created_at - b[1].created_at);
      if (rows.length >= 200) await tx.delete(rows[0][0]);
      await tx.put(noticeKey, { owner, gate, change, label: consent.label, summary, created_at: now });
      await this.audit(tx, now, 'circle.change_announced', { owner, gate, change });
      return { stored: true, created: true };
    });
    if (result.created) this.notify({ title: 'A circle protection change was announced', body: 'Open your circle notices to see the change and its waiting period.', path: '#circle', tag: `circle-${change}` }, now);
    return result.stored ? { stored: true } : result;
  }

  /** Three prepaid attempts, then explicit visible failure. No weakening clock runs on failure. */
  async deliverCircleChanges(now) {
    let next = null;
    const owner = (await this.storage.get('profile'))?.account;
    if (!owner) return next;
    const rows = [...(await this.storage.list({ prefix: 'circle-change:', limit: CIRCLE_CHANGES_KEPT })).values()];
    for (const row of rows) {
      if (row.status === 'cancelled') continue;
      if (row.next_attempt !== null && row.next_attempt <= now && !row.delivery_failed) {
        const claimed = await this.tx(async tx => {
          const current = await tx.get(circleChangeKey(row.id));
          if (!current || current.status === 'cancelled' || !current.next_attempt || current.next_attempt > now || current.delivery_failed) return false;
          if (current.attempts >= NOTICE_ATTEMPTS) {
            current.delivery_failed = true; current.next_attempt = null;
            await tx.put(circleChangeKey(current.id), current);
            const failedGate = await tx.get(key(current.gate));
            if (current.status === 'applied' && failedGate?.pending_notice === current.id) {
              delete failedGate.pending_notice; await tx.put(key(failedGate.id), failedGate);
            }
            return false;
          }
          current.attempts++; current.next_attempt = now + NOTICE_RETRY_MS;
          await tx.put(circleChangeKey(current.id), current); await this.scheduleWake(tx, current.next_attempt);
          return current.attempts;
        });
        if (!claimed) continue;
        const gate = await this.storage.get(key(row.gate));
        if (!gate) continue;
        const results = await Promise.all(row.targets.filter(t => t.state === 'pending').map(async target => {
          if (!circleRecipients(gate).includes(target.account)) return { account: target.account, state: 'stopped' };
          try {
            const r = await rpc(this.env.ACCOUNTS, target.account, 'circle-notice', { owner, gate: row.gate, change: row.id,
              summary: { kind: gate.kind, ...circleSettings(row.change, gate), removed_members: row.change.remove_members.length, added_approvers: row.change.enable_members.length, deleted: row.change.delete, weakening: row.weakening, wait_s: row.weakening ? DAY_SECONDS : 0,
                ...(row.change.detach_service ? { detach_service: row.change.detach_service } : {}) } });
            return { account: target.account, state: r.stored ? 'stored' : r.stopped ? 'stopped' : 'pending' };
          } catch { return target; }
        }));
        const at = Date.now();
        await this.tx(async tx => {
          const current = await tx.get(circleChangeKey(row.id));
          if (!current || current.status === 'cancelled' || current.attempts !== claimed) return;
          current.targets = current.targets.map(t => results.find(r => r.account === t.account) ?? t);
          const complete = current.targets.every(t => t.state !== 'pending');
          current.next_attempt = complete || current.attempts >= NOTICE_ATTEMPTS ? null : at + NOTICE_RETRY_MS;
          current.delivery_failed = !complete && current.attempts >= NOTICE_ATTEMPTS;
          const fresh = await tx.get(key(current.gate));
          if (current.delivery_failed && current.status === 'applied' && fresh.pending_notice === current.id) {
            delete fresh.pending_notice; await tx.put(key(fresh.id), fresh);
          }
          if (complete) {
            current.announced_at = at;
            if (current.weakening) { current.status = 'waiting'; current.effective_at = at + CIRCLE_LIMITS.weakeningMs; }
            if (fresh.pending_notice === current.id) { delete fresh.pending_notice; await tx.put(key(fresh.id), fresh); }
            await this.audit(tx, at, 'circle.change_scheduled', { gate: current.gate, change: current.id, effective_at: current.effective_at });
          }
          await tx.put(circleChangeKey(current.id), current);
          if (current.next_attempt || current.status === 'waiting') await this.scheduleWake(tx, current.next_attempt ?? current.effective_at);
        });
      }
      const fresh = await this.storage.get(circleChangeKey(row.id));
      if (fresh.status === 'waiting') {
        await this.tx(async tx => applyDueCircleChange(tx, await tx.get(key(fresh.gate)), now));
        if (fresh.effective_at > now) next = Math.min(next ?? Infinity, fresh.effective_at);
      }
      if (fresh.next_attempt) next = Math.min(next ?? Infinity, fresh.next_attempt);
    }
    return next;
  }
}

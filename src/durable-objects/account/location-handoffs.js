import { assert } from '../../utils/errors.js';
import { charge } from '../ledger.js';
import { scheduleCompaction } from './shared.js';
import { LOCATION_HANDOFF_LIMITS } from '../../utils/limits.js';

/**
 * Location sample handoffs (todo/owner_requests.md, ^location-sample-handoff): a slot a CLI opens,
 * which a phone fills once with samples sealed to the CLI's key, and the CLI empties. The account
 * holds only that ciphertext, until it is fetched or the slot expires (pruned as short-lived).
 * Mixed into AccountDO.
 */
const key = id => `lho:${id}`;
const asked = (row, requester) => row.requester.cid === requester.cid || row.requester.device_id === requester.device_id;

export class AccountLocationHandoffs {
  /** Open a slot for this device, paid now for its whole life. */
  async op_location_handoff_open({ id, requester, expires_at, amount }, now) {
    return this.tx(async tx => {
      const waiting = [...(await tx.list({ prefix: 'lho:' })).values()].filter(row => row.expires_at > now && row.requester.device_id === requester.device_id);
      assert(waiting.length < LOCATION_HANDOFF_LIMITS.open, 'too_many_handoffs', `At most ${LOCATION_HANDOFF_LIMITS.open} handoffs may wait at once for one device: receive one, or let it expire`, 429);
      const paid = await charge(tx, { id, kind: 'location_handoff', amount }, now);
      await tx.put(key(id), { id, requester, created_at: now, expires_at });
      await this.audit(tx, now, 'location_handoff.opened', { handoff_id: id, device_id: requester.device_id });
      await scheduleCompaction(tx, now);
      await this.scheduleWake(tx, expires_at);
      return { id, expires_at, charged: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
  }

  /** Keep what a phone sealed, once. Anyone holding the link may send; only ciphertext arrives. */
  async op_location_handoff_put({ id, sealed }, now) {
    return this.tx(async tx => {
      const row = await tx.get(key(id));
      assert(row && row.expires_at > now, 'handoff_expired', 'This link has expired or its samples were already received: ask the CLI for a new one (dba location receive)', 410);
      assert(!row.sealed, 'handoff_used', 'Samples were already sent with this link: ask the CLI for a new one (dba location receive)', 409);
      await tx.put(key(id), { ...row, sealed, sent_at: now });
      return { id, sent_at: now, bytes: sealed.length };
    });
  }

  /** What the phone sent, handed to the device that opened the slot and deleted; or that it still waits. */
  async op_location_handoff_take({ id, requester }, now) {
    return this.tx(async tx => {
      const row = await tx.get(key(id));
      assert(row && asked(row, requester) && row.expires_at > now, 'not_found', 'Handoff not found, or it expired', 404);
      if (!row.sealed) return { id, status: 'waiting', expires_at: row.expires_at };
      await tx.delete(key(id));
      await this.audit(tx, now, 'location_handoff.received', { handoff_id: id, device_id: requester.device_id });
      return { id, status: 'received', sent_at: row.sent_at, sealed: row.sealed };
    });
  }
}

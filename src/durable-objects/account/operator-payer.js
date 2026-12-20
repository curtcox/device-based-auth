import { randomId } from '../../utils/ids.js';
import { charge, readBalance, requireFunds, settleBy, money } from '../ledger.js';
import { localFunds, leaseShort } from '../tally.js';
import { requireCredentialBudget } from './links.js';
import { MINUTE } from '../../utils/time.js';

/**
 * Operator-paid model calls (task B17 VX10 payer `balance`; src/services/broker-operator.js):
 * broker_fee is charged and the most the call can cost is reserved on the account's tally lease
 * before the vendor is called; the vendor's reported usage is committed after it and the rest
 * released. A hold nobody
 * settles (the Worker stopped mid-stream) is charged in full once it is older than the longest a
 * call may run, by the next hold or by the alarm. Mixed into AccountDO (account-do.js).
 */
export const HOLD_STALE_MS = 15 * MINUTE;
const holdKey = id => `bhold:${id}`;
const monthOf = now => new Date(now).toISOString().slice(0, 7);

/** A capped credential's month spend moved by `delta` (a hold counts until it is settled). */
async function moveCredentialSpend(tx, cid, delta, now) {
  if (!cid || !delta) return;
  const cred = await tx.get(`cred:${cid}`);
  if (!cred) return;
  const spent = cred.broker_spend?.month === monthOf(now) ? cred.broker_spend.microdollars : 0;
  await tx.put(`cred:${cid}`, { ...cred, broker_spend: { month: monthOf(now), microdollars: Math.max(0, spent + delta) } });
}

export class AccountOperatorPayer {
  /**
   * Charge `fee` (broker_fee) and hold `hold` for one operator-paid call. A device credential's
   * monthly cap counts both. Returns the hold id the settlement names.
   */
  async op_broker_hold({ family, model, fee, hold, credential_cap }, now) {
    money(fee); money(hold);
    return this.tx(async tx => {
      await this.settleStaleHolds(tx, now, 2);
      const cred = credential_cap ? await tx.get(`cred:${credential_cap.cid}`) : null;
      if (credential_cap) requireCredentialBudget(cred, credential_cap, fee + hold, now);
      const state = await readBalance(tx, now, { flush: false });
      requireFunds(state, fee + hold, { price_microdollars: fee, hold_microdollars: hold });
      const paid = await charge(tx, { kind: 'broker_fee', amount: fee, aggregate: true }, now);
      const id = randomId('bhold_');
      const held = await localFunds(tx, now).reserve(state.tally_account, hold, { id });
      if (!held.ok) throw leaseShort(state.tally_account, fee + hold, { price_microdollars: fee, hold_microdollars: hold });
      await tx.put(holdKey(id), { id, family, model, amount: hold, account: state.tally_account, cid: credential_cap?.cid ?? null, created_at: now });
      await moveCredentialSpend(tx, credential_cap?.cid, fee + hold, now);
      await this.scheduleWake(tx, now + HOLD_STALE_MS);
      return { hold_id: id, cost_microdollars: paid.charged, hold_microdollars: hold, balance_microdollars: Math.max(paid.balance_microdollars - hold, 0) };
    });
  }

  /**
   * Charge `moderation` for one call of POST /api/v1/openai/moderations (api/moderation.js): no
   * vendor cost to hold, only the fee, counted against a device credential's monthly cap.
   */
  async op_moderation_charge({ price, credential_cap }, now) {
    money(price);
    return this.tx(async tx => {
      const cred = credential_cap ? await tx.get(`cred:${credential_cap.cid}`) : null;
      if (credential_cap) requireCredentialBudget(cred, credential_cap, price, now);
      const paid = await charge(tx, { kind: 'moderation', amount: price, aggregate: true }, now);
      await moveCredentialSpend(tx, credential_cap?.cid, price, now);
      return { cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
    });
  }

  /** Charge a hold's reported price (at most the hold) and release the rest. Settling twice is a no-op. */
  async op_broker_settle({ hold_id, amount, usage }, now) {
    money(amount);
    return this.tx(tx => this.settleHold(tx, hold_id, amount, usage, now));
  }

  async settleHold(tx, id, amount, usage, now) {
    const row = await tx.get(holdKey(id));
    if (!row) return { settled: false };
    const charged = Math.min(amount, row.amount);
    // Commit the reservation: the reported price is charged to the lease, the rest freed. A hold
    // made before money moved to tally (no `account`) was already taken from the old balance.
    if (row.account) {
      const before = (await readBalance(tx, now, { flush: false })).meter;
      const committed = await localFunds(tx, now).commit({ id: row.id, account: row.account }, charged);
      if (committed.ok) await settleBy(tx, before, committed);
    }
    const paid = await charge(tx, { id: row.id, kind: 'operator_tokens', amount: charged, metered: true, detail: { family: row.family, model: row.model, ...(usage ? { usage } : { usage: 'unreported' }) } }, now);
    await tx.delete(holdKey(id));
    await moveCredentialSpend(tx, row.cid, charged - row.amount, now);
    return { settled: true, cost_microdollars: charged, released_microdollars: row.amount - charged, balance_microdollars: paid.balance_microdollars };
  }

  /** Charge holds older than HOLD_STALE_MS in full (at most `limit`); returns when the next one goes stale. */
  async settleStaleHolds(tx, now, limit = 50) {
    let next = null;
    for (const row of (await tx.list({ prefix: 'bhold:', limit: 200 })).values()) {
      if (row.created_at + HOLD_STALE_MS > now) { next = Math.min(next ?? Infinity, row.created_at + HOLD_STALE_MS); continue; }
      if (limit-- <= 0) { next = now; break; }
      await this.settleHold(tx, row.id, row.amount, null, now);
    }
    return next;
  }

  /** Alarm: settle stale holds. */
  async settleDueHolds(now) {
    return this.tx(async tx => {
      await this.settleStaleProviderHolds(tx, now);
      return this.settleStaleHolds(tx, now);
    });
  }
}

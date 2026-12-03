import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { charge, readBalance, money } from '../ledger.js';
import { requireCredentialBudget } from './links.js';

/**
 * Operator-paid model calls (STATUS B17 VX10 payer `balance`; src/services/broker-operator.js):
 * broker_fee is charged and the most the call can cost is held from the balance before the vendor
 * is called; the vendor's reported usage is charged after it and the rest released. A hold nobody
 * settles (the Worker stopped mid-stream) is charged in full once it is older than the longest a
 * call may run, by the next hold or by the alarm. Mixed into AccountDO (account-do.js).
 */
export const HOLD_STALE_MS = 15 * 60_000;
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
      assert(state.balance_microdollars >= fee + hold, 'insufficient_balance', 'Insufficient balance for the most this call can cost', 402,
        { needed_microdollars: fee + hold - state.balance_microdollars, price_microdollars: fee, hold_microdollars: hold });
      const paid = await charge(tx, { kind: 'broker_fee', amount: fee, aggregate: true, annotate: s => { s.balance_microdollars -= hold; s.held_microdollars = (s.held_microdollars || 0) + hold; } }, now);
      const id = randomId('bhold_');
      await tx.put(holdKey(id), { id, family, model, amount: hold, cid: credential_cap?.cid ?? null, created_at: now });
      await moveCredentialSpend(tx, credential_cap?.cid, fee + hold, now);
      await this.scheduleWake(tx, now + HOLD_STALE_MS);
      return { hold_id: id, cost_microdollars: paid.charged, hold_microdollars: hold, balance_microdollars: paid.balance_microdollars };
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
      const state = await readBalance(tx, now, { flush: false });
      assert(state.balance_microdollars >= price, 'insufficient_balance', 'Insufficient balance for moderation', 402,
        { needed_microdollars: price - state.balance_microdollars, price_microdollars: price });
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
    const state = await readBalance(tx, now, { flush: true });
    state.balance_microdollars += row.amount;
    state.held_microdollars = Math.max(0, (state.held_microdollars || 0) - row.amount);
    await tx.put('balance', state);
    const paid = await charge(tx, { id: row.id, kind: 'operator_tokens', amount: charged, detail: { family: row.family, model: row.model, ...(usage ? { usage } : { usage: 'unreported' }) } }, now);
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
    return this.tx(tx => this.settleStaleHolds(tx, now));
  }
}

import { assert } from '../utils/errors.js';
import { tallyAccount, localFunds, leaseShort } from './tally.js';

/** Validate money at the boundary; balances are never floating point. */
export function money(value) {
  assert(Number.isSafeInteger(value) && value >= 0, 'invalid_money', 'Expected nonnegative integer micro-dollars');
  return value;
}

const day = now => new Date(now).toISOString().slice(0, 10);
const month = now => new Date(now).toISOString().slice(0, 7);
const ledgerKey = (at, id) => `ledger:${new Date(at).toISOString()}:${id}`;

/**
 * Fields readBalance adds from the meter for callers. They are never stored in the `balance` row:
 * the money itself lives in tally (./tally.js). A row from before the move keeps its last balance
 * as `pre_tally_balance_microdollars`, which is what the operator posts as the account's opening
 * entry in tally (tally PLAN §8 step 3).
 */
const VIEW = ['balance_microdollars', 'spendable_microdollars', 'held_microdollars', 'tally_account', 'meter'];
function stored(state) {
  const row = { ...state };
  for (const field of VIEW) delete row[field];
  return row;
}

/**
 * Start a new day and month in the row when theirs are over, writing (with `flush`) the day's
 * aggregated small charges (reads, decisions, tokens) as one ledger row per kind, and the month's
 * summary. Returns whether anything was over.
 */
async function rollPeriods(tx, row, now, flush) {
  const over = (summary, period) => Boolean(summary) && summary.period !== period;
  const dayOver = over(row.day, day(now)); const monthOver = over(row.month, month(now));
  if (dayOver) {
    const { period, aggregates } = row.day;
    const at = Date.parse(`${period}T23:59:59.999Z`);
    for (const [kind, agg] of Object.entries(aggregates || {})) {
      const id = `agg-${kind}-${period}`;
      if (flush && agg.amount > 0) await tx.put(ledgerKey(at, id), { id, kind, amount_microdollars: -agg.amount, count: agg.count, aggregate: true, period, created_at: at });
    }
    row.day = null;
  }
  if (monthOver) { if (flush) await tx.put(`month:${row.month.period}`, row.month); row.month = null; }
  row.day ||= { period: day(now), aggregates: {} };
  row.month ||= { period: month(now), spent_microdollars: 0, by_kind: {}, counts: {} };
  return dayOver || monthOver;
}

/**
 * Read the balance row (the account's spend summaries), rolling day and month summaries forward,
 * and add what the meter knows about the account's money:
 * - `balance_microdollars`: the account's DBA allowance in tally as last seen, less what is
 *   charged here and not yet settled (what to show, and what soft checks compare against);
 * - `spendable_microdollars`: what the current lease still covers (what a charge may use now);
 * - `held_microdollars`: reserved for calls still running (operator-paid model calls).
 *
 * On the first read of a new day that writes yesterday's aggregate ledger rows and last month's
 * summary:
 * - flush 'persist' (the default, for plain readers) also saves the rolled balance row, so later
 *   reads do not write them again;
 * - flush true is for callers that save the balance row themselves (charges);
 * - flush false writes nothing, for a read just before a charge in the same transaction (the
 *   charge then flushes once instead of twice).
 */
export async function readBalance(tx, now = Date.now(), { flush = 'persist' } = {}) {
  const state = (await tx.get('balance')) || {};
  const rolled = { ...state };
  // The last balance kept here before money moved to tally (see VIEW).
  if (Number.isSafeInteger(rolled.balance_microdollars) && rolled.balance_microdollars > 0 && rolled.pre_tally_balance_microdollars === undefined) {
    rolled.pre_tally_balance_microdollars = rolled.balance_microdollars;
  }
  const stale = await rollPeriods(tx, rolled, now, flush);
  if (stale && flush === 'persist') await tx.put('balance', stored(rolled));
  const account = await tallyAccount(tx);
  const meter = account ? await localFunds(tx, now).state(account) : null;
  return {
    ...rolled, tally_account: account, meter,
    balance_microdollars: meter ? meter.allowance_microdollars : 0,
    spendable_microdollars: meter && !meter.withdrawal_pending ? meter.remaining_microdollars : 0,
    held_microdollars: meter ? meter.reserved_microdollars : 0
  };
}

/**
 * Refuse unless the lease covers `amount`, inside a transaction. The refusal carries `lease`, so
 * AccountDO.tx renews the lease from tally and runs the transaction again; only if tally refuses
 * too does the caller get 402 (with `details`). Use it for a funds check made before a charge.
 */
export function requireFunds(state, amount, details = {}) {
  if (state.spendable_microdollars >= amount) return;
  if (!state.tally_account) assert(false, 'insufficient_balance', 'Insufficient balance', 402, { required_microdollars: amount, needed_microdollars: amount, price_microdollars: amount, ...details });
  throw leaseShort(state.tally_account, amount, { needed_microdollars: amount - state.spendable_microdollars, ...details });
}

/** Save the balance row (spend summaries, refresh digests, app budgets) without the meter view. */
export async function saveBalance(tx, state) { await tx.put('balance', stored(state)); }

/** Ask the alarm to settle with tally when a charge opens a settlement window or makes it due. */
export async function settleBy(tx, before, result) {
  if (result.flush_at === null || (before && before.flush_at !== null && !result.settle_due)) return;
  const alarm = await tx.getAlarm();
  if (alarm === null || alarm > result.flush_at) await tx.setAlarm(result.flush_at);
}

/** Add a charge to the month's and the day's totals. */
function countUsage(state, { kind, amount, audience }) {
  state.month.spent_microdollars += amount;
  state.day.spent_microdollars = (state.day.spent_microdollars || 0) + amount;
  state.month.by_kind[kind] = (state.month.by_kind[kind] || 0) + amount;
  state.month.counts[kind] = (state.month.counts[kind] || 0) + 1;
  // Today's counts per kind back the per-account daily issuance limit at no extra write.
  (state.day.counts ||= {})[kind] = (state.day.counts[kind] || 0) + 1;
  // Per-audience counts for the audience console: online decisions and sign-ins are billed to the
  // audience's owner, who wants to see them by site. Kept in the month row already being written,
  // so it costs no extra storage operation.
  if (typeof audience === 'string') {
    const usage = (state.month.by_audience ||= {})[audience] ||= { counts: {}, spent_microdollars: 0 };
    usage.counts[kind] = (usage.counts[kind] || 0) + 1;
    usage.spent_microdollars += amount;
  }
}

/**
 * Charge a fixed price inside a storage transaction, against the account's tally lease.
 * aggregate=true records the charge in today's summary instead of its own ledger row
 * (used for high-volume small charges: reads, decisions, tokens).
 * A non-aggregate charge with an id is made once: a second call returns the first receipt with
 * `duplicate: true` (and charges nothing), so callers must not do the paid-for work again.
 * `annotate(state)` may add bookkeeping to the balance row before it is written (no extra write).
 * Returns { charged, balance_microdollars } or the prior receipt with duplicate: true.
 * When the lease is short it throws a refusal that AccountDO.tx turns into a renewal and a retry.
 * `metered: true` records a charge the meter already took (a committed reservation) without taking
 * it again.
 */
export async function charge(tx, { id, kind, amount, aggregate = false, detail, receipt, annotate, metered = false }, now = Date.now()) {
  money(amount);
  if (id && !aggregate) {
    const prior = await tx.get(`receipt:${id}`);
    if (prior) return { ...prior, duplicate: true };
  }
  const state = await readBalance(tx, now, { flush: true });
  if (amount > 0 && !metered) {
    requireFunds(state, amount, { price_microdollars: amount });
    const result = await localFunds(tx, now).authorize(state.tally_account, amount);
    if (!result.ok) throw leaseShort(state.tally_account, amount, { needed_microdollars: amount - result.available_microdollars, price_microdollars: amount });
    await settleBy(tx, state.meter, result);
  }
  countUsage(state, { kind, amount, audience: detail?.audience });
  if (aggregate) {
    const agg = state.day.aggregates[kind] ||= { count: 0, amount: 0 };
    agg.count += 1; agg.amount += amount;
  } else {
    // The account's own activity history (GET /api/v1/transactions); the money is in tally.
    await tx.put(ledgerKey(now, id), { id, kind, amount_microdollars: -amount, created_at: now, ...(detail ? { detail } : {}) });
    // `receipt` adds what a retry needs to find what this charge paid for (no extra write).
    await tx.put(`receipt:${id}`, { id, charged: amount, created_at: now, ...receipt });
  }
  annotate?.(state);
  await tx.put('balance', stored(state));
  return { charged: amount, balance_microdollars: Math.max(state.balance_microdollars - (metered ? 0 : amount), 0) };
}

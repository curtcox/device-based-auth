/** What tally adds to a card payment, from the `topup` part of its `GET /v1/prices`. */
const ceilDiv = (a, b) => Math.floor((a + b - 1) / b);
const whole = (...values) => values.every(value => Number.isSafeInteger(value) && value >= 0);

/**
 * `{ fee, card }` in cents for a credit in cents: the top-up fee (none while `topup_fee` is null),
 * and the card cost of the whole payment. Null if the prices can't be read.
 */
export function tallyQuote(credit, topup) {
  const cost = topup?.card_cost; const rule = topup?.topup_fee;
  if (rule === undefined || !cost || !whole(credit, cost.per_mille, cost.fixed_cents) || cost.per_mille >= 1000) return null;
  if (rule && !whole(rule.per_mille, rule.maximum_microdollars)) return null;
  const fee = rule ? Math.min(ceilDiv(credit * rule.per_mille, 1000), Math.floor(rule.maximum_microdollars / 10000)) : 0;
  const total = ceilDiv((credit + fee + cost.fixed_cents) * 1000, 1000 - cost.per_mille);
  return { fee, card: total - credit - fee };
}

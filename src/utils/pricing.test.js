import { it, expect } from 'vitest';
import { PRICES, passesFloor, priceTable } from './pricing.js';
import { OPERATIONS } from './cost-policy.js';
import { tallyQuote } from './tally-quote.js';

it('keeps every price above the cost floor', () => {
  for (const op of Object.keys(OPERATIONS)) {
    expect(Number.isSafeInteger(PRICES[op]), op).toBe(true);
    expect(passesFloor(op), `${op}: ${JSON.stringify(priceTable().find(r => r.op === op))}`).toBe(true);
  }
  expect(Object.keys(PRICES).sort()).toEqual(Object.keys(OPERATIONS).sort());
});
it('passes payment costs through without reducing the credited deposit', () => {
  const card_cost = { per_mille: 29, fixed_cents: 30 };
  for (const topup_fee of [null, { per_mille: 50, maximum_microdollars: 5_000_000 }]) for (const credit of [500, 2000, 100000]) {
    const { fee, card } = tallyQuote(credit, { card_cost, topup_fee });
    expect((credit + fee + card) * 971 - 30_000).toBeGreaterThanOrEqual((credit + fee) * 1000);
  }
  expect(tallyQuote(500, { card_cost, topup_fee: null })).toEqual({ fee: 0, card: 46 });
  for (const unreadable of [undefined, {}, { card_cost }, { topup_fee: null }]) expect(tallyQuote(500, unreadable)).toBeNull();
});

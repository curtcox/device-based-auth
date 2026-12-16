import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { priceList, ceilingPrice } from '../src/utils/price-list.js';
import { floorPrice, margin, marginAt, MARGIN_CEILING, PRICES } from '../src/utils/pricing.js';
import { OPERATIONS } from '../src/utils/cost-policy.js';

it('matches the checked-in pricing/prices.json (node scripts/generate-prices.mjs)', () => {
  expect(readFileSync(new URL('../pricing/prices.json', import.meta.url), 'utf8')).toBe(`${JSON.stringify(priceList(), null, 2)}\n`);
});

it('generates a band from floor to the 50% ceiling for every operation', () => {
  const { skus } = priceList();
  expect(Object.keys(skus).sort()).toEqual(Object.keys(OPERATIONS).sort());
  for (const [op, sku] of Object.entries(skus)) {
    expect(sku.floor_microdollars, op).toBe(floorPrice(op));
    expect(sku.ceiling_microdollars, op).toBeGreaterThanOrEqual(sku.floor_microdollars);
    expect(sku.price_microdollars, op).toBe(PRICES[op]);
    expect(sku.price_microdollars, op).toBeGreaterThanOrEqual(sku.floor_microdollars);
  }
  // The ceiling is the highest price at or under the 50% margin.
  for (const op of Object.keys(OPERATIONS)) {
    expect(marginAt(op, ceilingPrice(op)), op).toBeLessThanOrEqual(MARGIN_CEILING);
    expect(marginAt(op, ceilingPrice(op) + 1), op).toBeGreaterThan(MARGIN_CEILING);
  }
  expect(skus.audience.margin).toBeCloseTo(margin('audience'), 3);
  // The owner approved the last proposed prices (D13, D17) on 2026-12-15.
  for (const [op, sku] of Object.entries(skus)) expect(sku.status, op).toBe('in effect');
});

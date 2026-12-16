import { it, expect } from 'vitest';
import { aboveCeiling } from './check-price-ceiling.mjs';
import { MARGIN_CEILING, margin, marginAt, floorPrice, PRICES } from '../src/utils/pricing.js';
import { OPERATIONS } from '../src/utils/cost-policy.js';

it('measures margin after payment losses, tally\'s share and the worst-case cost', () => {
  // The first audit's figure: audience at 100 µ$ against 22, about 76%.
  expect(marginAt('audience', 100)).toBeCloseTo(0.761, 3);
  // Nothing keeps more than it brings in.
  for (const op of Object.keys(OPERATIONS)) expect(margin(op), op).toBeLessThanOrEqual(1);
  expect(floorPrice('audience')).toBeLessThan(PRICES.audience);
});

it('lists exactly the prices above the ceiling, highest margin first', () => {
  const rows = aboveCeiling();
  expect(rows.every(r => r.margin > MARGIN_CEILING)).toBe(true);
  expect(rows.map(r => r.margin)).toEqual([...rows.map(r => r.margin)].sort((a, b) => b - a));
  const listed = new Set(rows.map(r => r.op));
  for (const op of Object.keys(OPERATIONS)) if (!listed.has(op)) expect(margin(op), op).toBeLessThanOrEqual(MARGIN_CEILING);
});

it('keeps every price at or below the ceiling, or lists why here (§4.2.2)', () => {
  expect(aboveCeiling().map(r => r.op)).toEqual([]);
});

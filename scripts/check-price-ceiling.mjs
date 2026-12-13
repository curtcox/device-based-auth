#!/usr/bin/env node
// Warn (never fail) for every price whose margin is above the PRINCIPLES.md §4.2.2 ceiling.
// The floor is enforced by src/utils/pricing.test.js; this is the "CI SHOULD warn" half of
// §4.2.3. In GitHub Actions each one is an annotation; elsewhere a plain line. Task ^sku-ceiling.
import { OPERATIONS } from '../src/utils/cost-policy.js';
import { MARGIN_CEILING, margin, price, floorPrice } from '../src/utils/pricing.js';

/** Operations above the ceiling, highest margin first. */
export function aboveCeiling() {
  return Object.keys(OPERATIONS)
    .map(op => ({ op, price: price(op), floor: floorPrice(op), margin: margin(op) }))
    .filter(row => row.margin > MARGIN_CEILING)
    .sort((a, b) => b.margin - a.margin);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const rows = aboveCeiling();
  const prefix = process.env.GITHUB_ACTIONS ? '::warning file=src/utils/pricing.js,title=Price above the 50% margin ceiling::' : 'warning: ';
  for (const r of rows) console.log(`${prefix}${r.op} is ${r.price} µ$ with a ${(r.margin * 100).toFixed(1)}% margin (floor ${r.floor} µ$); lower it toward the floor or list its reason (PRINCIPLES.md §4.2.2)`);
  console.log(`${rows.length} of ${Object.keys(OPERATIONS).length} prices above the ${MARGIN_CEILING * 100}% margin ceiling.`);
}

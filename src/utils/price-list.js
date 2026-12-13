import { OPERATIONS, worstCaseCost, COST_POLICY } from './cost-policy.js';
import { PRICES, MARGIN_CEILING, LEDGER_SHARE_PER_10000, floorPrice, margin, marginAt } from './pricing.js';

/**
 * Prices owner-proposed and charged but not yet approved (docs/business/pricing.md: D13 gate
 * requests and confirmations, D17 named address lists, and the account export priced at its floor).
 * Every other price is in effect.
 */
const PROPOSED = Object.freeze({ gate: 'D13', gate_webhook: 'D13', gate_vendor: 'D13', confirm: 'D13', address_list: 'D17', address_list_day: 'D17', export: 'owner, 2026-12-13: at its floor', address_check: 'D17' });

/** Highest price whose margin stays at or under the §4.2.2 ceiling. */
export function ceilingPrice(op) {
  let p = floorPrice(op);
  while (marginAt(op, p + 1) <= MARGIN_CEILING) p++;
  return p;
}

/**
 * The price list generated from the cost model (PRINCIPLES.md §4.1.6, §4.2.3, §4.2.4): for each
 * operation its worst-case cost, the band the model allows (floor and 50% ceiling) and the price
 * charged, which the owner sets within or above the band (above it, CI warns:
 * scripts/check-price-ceiling.mjs). pricing/prices.json is this, checked in
 * (node scripts/generate-prices.mjs); GET /api/v1/prices serves it with the operator's labels.
 */
export function priceList() {
  const skus = {};
  for (const op of Object.keys(OPERATIONS).sort()) {
    skus[op] = {
      price_microdollars: PRICES[op], worst_case_cost_microdollars: Math.ceil(worstCaseCost(op)),
      floor_microdollars: floorPrice(op), ceiling_microdollars: ceilingPrice(op),
      margin: Math.round(margin(op) * 1000) / 1000,
      status: PROPOSED[op] ? `proposed (${PROPOSED[op]})` : 'in effect',
    };
  }
  return {
    version: 1, currency: 'USD', unit: 'microdollars',
    generated_from: ['src/utils/cost-policy.js', 'src/utils/pricing.js'],
    rules: { revenue_kept: COST_POLICY.revenueKept, minimum_margin_multiple: COST_POLICY.minimumMargin, ledger_share_per_10000: LEDGER_SHARE_PER_10000, margin_ceiling: MARGIN_CEILING },
    skus,
  };
}

/** The live list: the generated one, labeled with who runs this instance and on what (§4.1.6). */
export function labeledPriceList(env) {
  return { operator: env.PRICES_OPERATOR || 'devicebasedauth.org', platform: env.PRICES_PLATFORM || 'cloudflare-workers', ...priceList() };
}

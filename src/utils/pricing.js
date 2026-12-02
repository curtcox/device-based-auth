import { worstCaseCost, COST_POLICY, OPERATIONS } from './cost-policy.js';

/** Prices in integer micro-dollars. The only place prices live. */
export const PRICES = Object.freeze({ issue: 89, renew: 25, decision: 15, read: 9, joined_read: 14, event_token: 10, event_receipt: 10, provider_event: 17, provider_token: 20, provider_proxy: 20, provider_proxy_mib: 5, provider_watch: 362, provider_watch_event: 20, app_budget_check: 30, token: 9, login: 15, audience: 100, gate: 22, gate_webhook: 23, gate_vendor: 30, confirm: 14, notice: 200, address_list: 242, address_list_day: 15, trust_change: 100, link_token: 20, workload_exchange: 100, group_invite: 30, identity_exchange: 20, gateway_call: 20, broker_fee: 20, provenance_sign: 10 });
// trust_change, link_token, workload_exchange, identity_exchange, gateway_call, broker_fee and provenance_sign are the D37 family prices (STATUS D37, owner-approved
// 2026-12-01); the flag d37_prices (on by default) can take every route that charges them off at once.
// provider_watch (VX4(a) watch routes, per route per 30 days of renewals) is the D37 family floor
// (todo/vendor_integrations.md §8: unpriced families take the floor when built); so is
// provider_watch_event, a watch route's delivery with the changed item read for it.
export const MINIMUM_DEPOSIT_CENTS = 500;
export const MAXIMUM_DEPOSIT_CENTS = 100000;

/** Price of one operation. */
export function price(op) {
  if (!Object.hasOwn(PRICES, op)) throw new Error(`unknown operation ${op}`);
  return PRICES[op];
}

/** Lowest price that keeps the required margin after payment losses. */
export function floorPrice(op) {
  return Math.ceil(COST_POLICY.minimumMargin * Math.ceil(worstCaseCost(op)) / COST_POLICY.revenueKept);
}

/** True when the price keeps the required margin after payment losses. */
export function passesFloor(op) {
  return price(op) * COST_POLICY.revenueKept >= COST_POLICY.minimumMargin * Math.ceil(worstCaseCost(op));
}

/** A table for the pricing page and /api/public/config. */
export function priceTable() {
  return Object.keys(OPERATIONS).map(op => ({ op, price_microdollars: price(op), worst_case_cost_microdollars: Math.ceil(worstCaseCost(op)), floor_microdollars: floorPrice(op) }));
}

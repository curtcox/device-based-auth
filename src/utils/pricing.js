import { worstCaseCost, COST_POLICY, OPERATIONS, operatorListCost } from './cost-policy.js';

/** Prices in integer micro-dollars. The only place prices live. */
export const PRICES = Object.freeze({ issue: 89, renew: 25, decision: 15, read: 9, joined_read: 14, event_token: 10, event_receipt: 10, provider_event: 17, provider_token: 20, provider_proxy: 20, provider_proxy_mib: 5, provider_watch: 362, provider_watch_event: 20, directory_sync: 40, directory_fact: 25, app_budget_check: 30, token: 9, login: 15, audience: 100, gate: 22, gate_webhook: 23, gate_vendor: 30, confirm: 14, notice: 200, address_list: 242, address_list_day: 15, trust_change: 100, link_token: 20, workload_exchange: 100, group_invite: 30, identity_exchange: 20, gateway_call: 20, broker_fee: 20, provenance_sign: 10, operator_tokens: 15, operator_media: 4, moderation: 10 });
// trust_change, link_token, workload_exchange, identity_exchange, gateway_call, broker_fee and provenance_sign are the D37 family prices (STATUS D37, owner-approved
// 2026-12-01); the flag d37_prices (on by default) can take every route that charges them off at once.
// provider_watch (VX4(a) watch routes, per route per 30 days of renewals) is the D37 family floor
// (todo/vendor_integrations.md §8: unpriced families take the floor when built); so is
// provider_watch_event, a watch route's delivery with the changed item read for it.
// directory_sync (one daily G6 Google Directory, Entra or GitHub reconcile run) and directory_fact (each roster fact it writes,
// charged with the run) are floor prices too.
// moderation (POST /api/v1/openai/moderations: OpenAI's free moderation in the operator's organization) is a floor price,
// and so is operator_media (charged with broker_fee on an operator-paid call carrying inline images or documents).
// operator_tokens is the fixed part of an operator-paid model call (VX10 `balance` payer), at its
// floor: the call's price is ceil(OPERATOR_MARKUP × the vendor's list cost) + operator_tokens
// (todo/vendor_integrations.md VX10; the D37 rule for families priced when built). 1.64 × 0.92 keeps
// more than the 1.5 margin on the tokens themselves.
export const OPERATOR_MARKUP = 1.64;

/** What an operator-paid call's usage costs the account, in µ$ (broker_fee is charged apart). */
export function operatorPrice(family, model, usage) {
  return Math.ceil(OPERATOR_MARKUP * operatorListCost(family, model, usage)) + price('operator_tokens');
}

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

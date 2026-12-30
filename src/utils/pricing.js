import { worstCaseCost, COST_POLICY, OPERATIONS, operatorListCost } from './cost-policy.js';

/** Prices in integer micro-dollars. The only place prices live. */
export const PRICES = Object.freeze({ issue: 111, renew: 27, decision: 18, read: 12, joined_read: 17, event_token: 14, event_receipt: 14, provider_event: 20, provider_token: 20, provider_proxy: 20, provider_proxy_mib: 5, provider_watch: 366, provider_watch_event: 23, directory_sync: 43, directory_fact: 28, app_budget_check: 33, token: 12, login: 18, audience: 47, gate: 25, gate_webhook: 27, gate_vendor: 33, confirm: 17, notice: 200, account_event: 27, address_list: 245, address_list_day: 18, export: 25, address_check: 12, trust_change: 67, link_token: 20, workload_exchange: 100, group_invite: 33, identity_exchange: 19, gateway_call: 20, broker_fee: 23, provenance_sign: 12, operator_tokens: 18, operator_media: 7, moderation: 14, ca_create: 35, ca_upload: 111, link_call: 17, login_timed: 22, login_device: 25, home_link: 10, change_request: 72, location_handoff: 49 });
// audience, trust_change and identity_exchange sit at the 50% margin ceiling (PRINCIPLES.md §4.2.2;
// owner decision 2026-12-15); the rest are at or near their floors.
// account_event (one account change pushed to one of the owner's audiences) is a floor price
// (owner decision 2026-12-19).
// login_timed (a sign-in the user's latency rule timed, charged to the site like login: done/signin_latency.md)
// is a floor price (owner decision 2026-12-13; raised to 22 µ$ for ^session-events, owner decision 2026-12-30).
// login_device (a device signing in to a site as itself, charged to the site like login:
// spec/device-sign-in.md) is a floor price, approved by the owner 2026-12-20.
// link_call (one Twilio SMS or call, or ElevenLabs speech, made with a secret link: task B19 C5)
// is a floor price (owner decision 2026-12-13); the vendor bills its own usage to the owner.
// ca_create and ca_upload (customer CAs, task B6 CA2) are floor prices, each prepaying a
// year of the CA's record (owner decision 2026-12-13, done/customer_ca_mtls.md §9 Q2).
// trust_change, link_token, workload_exchange, identity_exchange, gateway_call, broker_fee and provenance_sign are the D37 family prices (task D37, owner-approved
// 2026-12-01); the flag d37_prices (on by default) can take every route that charges them off at once.
// provider_watch (VX4(a) watch routes, per route per 30 days of renewals) is the D37 family floor
// (todo/vendor_integrations.md §8: unpriced families take the floor when built); so is
// provider_watch_event, a watch route's delivery with the changed item read for it.
// directory_sync (one daily G6 Google Directory, Entra or GitHub reconcile run) and directory_fact (each roster fact it writes,
// charged with the run) are floor prices too.
// moderation (POST /api/v1/openai/moderations: OpenAI's free moderation in the operator's organization) is a floor price,
// and so is operator_media (charged with broker_fee on an operator-paid call carrying inline images or documents).
// home_link (charged with issue when a device links its home account, spec/home-links.md,
// todo/device_principals.md DP1) is a floor price, and so is change_request (asking the owner to
// approve one change, api/change-requests.js); both approved 2026-12-20. location_handoff (a phone's
// location samples sealed to the CLI, api/location-handoffs.js) takes its floor when built (D37).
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

/**
 * tally's share of a price (tally PLAN §7): settling with the shared ledger costs at most 21 µ$
 * per 10,000 µ$ of revenue, counted as cost on top of the operation's own.
 */
export const LEDGER_SHARE_PER_10000 = 21;
const ledgerCost = p => Math.ceil(p * LEDGER_SHARE_PER_10000 / 10000);
const passes = (p, op) => p * COST_POLICY.revenueKept >= COST_POLICY.minimumMargin * (Math.ceil(worstCaseCost(op)) + ledgerCost(p));

/** Lowest price that keeps the required margin after payment losses and tally's share. */
export function floorPrice(op) {
  let p = Math.ceil(COST_POLICY.minimumMargin * Math.ceil(worstCaseCost(op)) / COST_POLICY.revenueKept);
  while (!passes(p, op)) p++;
  return p;
}

/** True when the price keeps the required margin after payment losses and tally's share. */
export function passesFloor(op) {
  return passes(price(op), op);
}

/** PRINCIPLES.md §4.2.2: no price SHOULD keep more than half of what it brings in as margin. */
export const MARGIN_CEILING = 0.5;

/**
 * The share of a price left after payment losses, tally's share and the worst-case cost: the
 * margin §4.2.2 caps (CI warns above MARGIN_CEILING, scripts/check-price-ceiling.mjs).
 */
export function margin(op) {
  return marginAt(op, price(op));
}

/** The margin `op` would keep at price `p` µ$. */
export function marginAt(op, p) {
  const kept = p * COST_POLICY.revenueKept;
  return (kept - Math.ceil(worstCaseCost(op)) - ledgerCost(p)) / kept;
}

/** A table for the pricing page and /api/public/config. */
export function priceTable() {
  return Object.keys(OPERATIONS).map(op => ({ op, price_microdollars: price(op), worst_case_cost_microdollars: Math.ceil(worstCaseCost(op)), floor_microdollars: floorPrice(op) }));
}

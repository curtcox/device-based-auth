/**
 * GET /api/v1/books (PRINCIPLES.md §4.3.3, §4.3.4): this service's aggregate books, public, so
 * anyone can check that the margin is small. Modelled on hashbin.org's /v1/books. The reserve
 * model and the quarterly reviews are in docs/business/reserve.md and docs/business/reviews.md.
 */
import { COST_POLICY } from '../utils/cost-policy.js';
import { rpc } from '../utils/rpc.js';
import { HOUR_SECONDS } from '../utils/time.js';

export const BOOKS_FORMAT = 'dba-books/1';
const MONTHS = 12;
const CACHE_SECONDS = HOUR_SECONDS;

/**
 * The operator's cash reserve as last confirmed by the owner at a quarterly review
 * (docs/business/reviews.md): { microdollars, confirmed_on }, or null before the first.
 */
export const RESERVE_HELD = null;

/**
 * The reserve target (docs/business/reserve.md): twelve months of fixed costs, the work customers
 * have prepaid and not yet used, and an incident buffer equal to the loss budget. Every price
 * covers at least `minimumMargin` × its worst-case cost, so what is still owed can never exceed
 * the kept revenue divided by that. Users' balances are theirs, held in tally, and not counted.
 */
export function reserveTarget(revenue) {
  const parts = {
    fixed_costs_12_months_microdollars: 12 * COST_POLICY.fixedMonthlyMicrodollars,
    prepaid_obligations_microdollars: Math.ceil(revenue * COST_POLICY.revenueKept / COST_POLICY.minimumMargin),
    chargeback_buffer_microdollars: 0,
    incident_buffer_microdollars: COST_POLICY.lossBudgetCentsPerYear * 10000,
  };
  return { target_microdollars: Object.values(parts).reduce((sum, part) => sum + part, 0), ...parts };
}

/** The `dba-books/1` document from SafetyDO's monthly totals. */
export function buildBooks(months, env = {}, now = Date.now()) {
  const fixed = COST_POLICY.fixedMonthlyMicrodollars;
  const rows = months.map(({ period, revenue_microdollars: revenue, metered_costs_microdollars: metered, days_measured }) => {
    const kept = Math.floor(revenue * COST_POLICY.revenueKept);
    const surplus = kept - metered - fixed;
    return { period, revenue_microdollars: revenue, revenue_kept_microdollars: kept, metered_costs_microdollars: metered, days_measured, fixed_costs_microdollars: fixed, surplus_microdollars: surplus, margin: kept > 0 ? Math.round(surplus / kept * 100) / 100 : null };
  });
  return {
    format: BOOKS_FORMAT, operator: env.PRICES_OPERATOR || 'devicebasedauth.org', generated_at: new Date(now).toISOString(),
    currency: 'USD', unit: 'microdollars', revenue_kept_share: COST_POLICY.revenueKept, prices_url: '/api/v1/prices',
    months: rows,
    reserve: { ...reserveTarget(rows.reduce((sum, row) => sum + row.revenue_microdollars, 0)), held: RESERVE_HELD },
    notes: [
      'revenue_microdollars is what tally settled for this service in the month (UTC). Accounts settle at least weekly while they are charged, so the last days of a month can appear in the next. tally\'s ledger is the authority.',
      'revenue_kept_microdollars is the share expected to be kept after refunds and disputes.',
      'metered_costs_microdollars adds up the days measured from Cloudflare\'s analytics at list prices: Workers and Durable Objects, not R2 or email, and not an invoice. A day that could not be measured is missing from days_measured.',
      'fixed_costs_microdollars is this service\'s own estimate (its domain). Bills shared with other services are tally\'s.',
      'reserve.held is null until the owner has confirmed a figure at a quarterly review.',
    ],
  };
}

/** The route: cached an hour at each edge, so readers add almost no work. */
export async function books(request, env) {
  const cache = typeof caches === 'undefined' ? null : caches.default;
  const key = new Request(new URL('/api/v1/books', request.url));
  const cached = await cache?.match(key);
  if (cached) return cached;
  const { months } = await rpc(env.SAFETY, 'global', 'books', { limit: MONTHS });
  const response = Response.json(buildBooks(months, env), { headers: { 'Cache-Control': `public, max-age=${CACHE_SECONDS}`, 'Access-Control-Allow-Origin': '*' } });
  await cache?.put(key, response.clone());
  return response;
}

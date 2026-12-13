import { PUBLIC } from '../auth/scopes.js';
import { ApiError } from '../utils/errors.js';
import { topupUrl } from '../durable-objects/tally.js';

const V1 = '/api/v1';

/**
 * Routes taken out of /api/v1/, each kept answering 410 with a typed code through a published
 * deprecation window (PRINCIPLES.md §8.3.2, §8.3.4; frontend/docs/index.html "Retired routes"),
 * so an old client learns where to go instead of getting a bare 404. Declared here and spread
 * into API_ROUTES (src/index.js), which stays the only dispatch table.
 */
export const RETIRED = Object.freeze({
  checkout: {
    removed_on: '2026-12-09',
    gone_until: '2027-12-09',
    code: 'checkout_moved',
    message: 'Deposits moved to tally on 2026-12-09: top up there and give DBA an allowance (topup_url)',
  },
});

export const RETIRED_ROUTES = [
  // Stripe Checkout deposits, replaced by tally top-ups (task L9, ^checkout-410).
  { method: 'POST', path: `${V1}/payments/checkout`, access: PUBLIC, handler: 'retired', retired: 'checkout',
    summary: 'Retired 2026-12-09: deposits moved to tally. Answers 410 checkout_moved with topup_url until 2027-12-09 (/docs/#retired).' },
];

/** Answer a retired route: 410, its typed code, the dates of its window and where to go now. */
export function retired(route, env) {
  const { code, message, removed_on, gone_until } = RETIRED[route.retired];
  throw new ApiError(410, code, message, { topup_url: topupUrl(env), removed_on, gone_until });
}

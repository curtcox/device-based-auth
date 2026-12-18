/**
 * Money lives in tally (the shared ledger, ../tally; tally.devicebasedauth.org). Each account's
 * spending on devicebasedauth.org is metered locally against a lease tally grants on the user's
 * DBA allowance (`hold:<acct>:dba`), and settled in batches from the AccountDO alarm. tally's
 * client is vendored unmodified in src/vendor/tally/.
 *
 * Charges happen inside AccountDO's storage transaction through `localMeter`, which never calls
 * the network. When the lease is short the charge throws a refusal carrying `lease`; AccountDO's
 * `tx()` leaves the transaction, renews the lease with `meter.ensure` and runs the transaction
 * again (account-do.js).
 */
import { createMeter, localMeter } from '../vendor/tally/index.js';
import { STATE } from '../vendor/tally/local.js';
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';

export const SERVICE = 'dba';
const DEFAULT_ORIGIN = 'https://tally.devicebasedauth.org';

/**
 * The tally account that pays for this AccountDO: the account itself (a devicebasedauth.org
 * `acct` is tally's account id). Null before the account exists.
 */
export async function tallyAccount(tx) {
  return (await tx.get('profile'))?.account ?? null;
}

/** The local half of the meter on this transaction (or on plain storage, for reads). */
export const localFunds = (tx, now = Date.now()) => localMeter({ storage: tx, now: () => now });

/** `account`'s reservations on its lease: { id: amount }. */
export const reservationIds = async (tx, account) => (await tx.get(STATE + account))?.reservations ?? {};

/** A refusal raised inside a transaction when the lease cannot cover `amount`. */
export function leaseShort(account, amount, details = {}) {
  const error = new ApiError(402, 'insufficient_balance', 'Insufficient balance', { required_microdollars: amount, price_microdollars: amount, ...details });
  error.lease = { account, amount };
  return error;
}

/** Where a user adds money or allowance: tally's page for devicebasedauth.org. */
export function topupUrl(env) {
  try {
    const url = new URL(env.TALLY_ORIGIN || DEFAULT_ORIGIN);
    if (url.username || url.password) return `${DEFAULT_ORIGIN}/?service=${SERVICE}`;
    return new URL(`/?service=${SERVICE}`, url).href;
  } catch { return `${DEFAULT_ORIGIN}/?service=${SERVICE}`; }
}

/** tally's origin for HTTP calls (a service binding ignores the host). */
export const tallyOrigin = env => env.TALLY_ORIGIN || DEFAULT_ORIGIN;

/**
 * How DBA reaches tally: the TALLY service binding when there is one, else HTTPS to an explicitly
 * configured TALLY_ORIGIN (production until tally's Worker exists, and local dev at
 * http://localhost:8790). Null when neither is set.
 */
export function tallyFetch(env) {
  if (env.TALLY?.fetch) return request => env.TALLY.fetch(request);
  if (!env.TALLY_ORIGIN) return null;
  try {
    const url = new URL(env.TALLY_ORIGIN);
    const local = env.ENVIRONMENT === 'local' && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.username || url.password || (url.protocol !== 'https:' && !local)) return null;
  } catch { return null; }
  return request => fetch(request);
}

/**
 * Every settlement passes here, whether an alarm or an action made it, so this is where the
 * public books (src/services/books.js) learn what tally accepted: one amount, with no account.
 * The books must never hold up or fail a payment, so a total that cannot be recorded is dropped;
 * tally's ledger stays the authority.
 */
function countingRevenue(env, send) {
  if (!env.SAFETY) return send;
  return async request => {
    const response = await send(request);
    if (!response.ok || new URL(request.url).pathname !== '/v1/service/settlements') return response;
    try {
      const { results = [] } = await response.clone().json();
      const amount = results.reduce((sum, r) => sum + (Number.isSafeInteger(r?.accepted_microdollars) ? r.accepted_microdollars : 0), 0);
      if (amount > 0) await rpc(env.SAFETY, 'global', 'books-revenue', { amount });
    } catch (error) { console.error('Books not updated', error.message); }
    return response;
  };
}

/**
 * The full meter for an AccountDO's storage. Without a way to reach tally and a key (a deployment
 * before TALLY_KEY is set) every renewal is refused as unavailable: paid work fails closed.
 */
export function tallyMeter(env, storage) {
  const send = tallyFetch(env);
  if (!send || !env.TALLY_KEY) {
    const unavailable = async (_acct, amount = 0) => ({ ok: false, code: 'ledger_unavailable', required_microdollars: amount });
    return { ensure: unavailable, refresh: unavailable, flush: async () => ({ sent: 0, failed: 0, next_at: null }), nextFlushAt: async () => null, state: acct => localMeter({ storage }).state(acct) };
  }
  return createMeter({ service: SERVICE, storage, ledger: { fetch: countingRevenue(env, send), key: env.TALLY_KEY, origin: env.TALLY_ORIGIN || DEFAULT_ORIGIN } });
}

/**
 * Does the account hold any money in tally: its balance, or an allowance for any service? tally
 * tells only DBA (tally DECISIONS T29), and no more than yes or no. Null when it did not say.
 * @returns {Promise<boolean|null>}
 */
export async function holdsMoney(env, account) {
  const send = tallyFetch(env);
  if (!send || !env.TALLY_KEY) return null;
  try {
    const response = await send(new Request(`${tallyOrigin(env)}/v1/service/accounts/${encodeURIComponent(account)}`, { headers: { Authorization: `Service ${env.TALLY_KEY}` }, signal: AbortSignal.timeout(10000) }));
    const { holds_money: holds } = response.ok ? await response.json() : {};
    return typeof holds === 'boolean' ? holds : null;
  } catch { return null; }
}

/** The API error for a meter refusal outside a transaction: 402 to add money, 503 if tally is down. */
export function refusalError(refusal, env, details = {}) {
  if (refusal.code === 'ledger_unavailable') return new ApiError(503, 'ledger_unavailable', 'Billing is temporarily unavailable; try again shortly', { price_microdollars: refusal.required_microdollars, retry_after_seconds: 30 });
  // required_microdollars is the cross-site name (spec/conventions.md); price_ is kept as an alias.
  return new ApiError(402, 'insufficient_balance', 'Insufficient balance', {
    required_microdollars: refusal.required_microdollars,
    price_microdollars: refusal.required_microdollars,
    needed_microdollars: Math.max(refusal.required_microdollars - (refusal.available_microdollars || 0), 0),
    ...details,
    topup_url: topupUrl(env)
  });
}

/**
 * Local development only: adds `amount` µ$ to the account's money in a local tally (`wrangler dev`
 * of ../tally) and moves it into the DBA allowance, as a top-up would. tally refuses these routes
 * outside local mode.
 */
export async function devFund(env, account, amount, key) {
  const send = tallyFetch(env);
  if (!send) throw new ApiError(503, 'ledger_unavailable', 'No local tally is configured (TALLY_ORIGIN)');
  const origin = env.TALLY_ORIGIN || DEFAULT_ORIGIN;
  for (const [path, body, suffix] of [['/v1/dev/topups', { credit_microdollars: amount }, 'topup'], [`/v1/allowances/${SERVICE}`, { amount_microdollars: amount }, 'allowance']]) {
    const response = await send(new Request(`${origin}${path}`, { method: 'POST', headers: { Authorization: `LocalDev ${account}`, 'Content-Type': 'application/json', 'Idempotency-Key': `dba-dev-${suffix}-${key}` }, body: JSON.stringify(body) }));
    if (!response.ok) throw new ApiError(502, 'ledger_refused', `Local tally refused ${path}`, { status: response.status });
  }
}

/**
 * One model-broker call paid through a provider link, in the steps every such route shares:
 * charge the fee and get the link's token (payThroughLink), call the vendor and note what its
 * answer says about the link (linkExchange), then answer with the DBA-* headers (linkAnswer).
 * Refusals before the charge cost nothing; once charged, the fee stands whatever the vendor answers.
 */
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { FAMILIES, vendorError } from '../services/broker.js';
import { MINUTE } from '../utils/time.js';

// Spelled out, not built from the provider's name, so the generated error reference lists each.
const UNREACHABLE = {
  anthropic: () => new ApiError(502, 'anthropic_unreachable', 'anthropic could not be reached'),
  google: () => new ApiError(502, 'google_unreachable', 'google could not be reached'),
  microsoft: () => new ApiError(502, 'microsoft_unreachable', 'microsoft could not be reached'),
  openai: () => new ApiError(502, 'openai_unreachable', 'openai could not be reached')
};
const JSON_TYPE = { 'Content-Type': 'application/json' };

/**
 * Charge a call to the account and get the paying link's token.
 * @param {object} env
 * @param {object} auth
 * @param {{ family: string, link?: string, cap?: object|null, fee?: number }} call `cap` is what
 *   requireModelGrant returned; `fee` defaults to broker_fee
 * @returns {Promise<{ paid: object, spec: object }>} the charge, and the family's route for the
 *   link's provider
 */
export async function payThroughLink(env, auth, { family, link, cap, fee = price('broker_fee') }) {
  const paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: fee, ...(cap ? { credential_cap: cap } : {}) });
  return { paid, spec: FAMILIES[family].routes[paid.provider] };
}

function retryAfterSeconds(header) {
  if (!header) return 60;
  const seconds = /^\d{1,10}$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000);
  return Number.isFinite(seconds) ? seconds : 60;
}

/** Tell the account when an answer changes what it knows of the link (refused, limited, or well again). */
async function recordLinkResult(env, auth, paid, response) {
  const status = response.status;
  if (![401, 403, 429].includes(status) && !(response.ok && paid.vendor_limited_until)) return paid;
  try {
    const event = await rpc(env.ACCOUNTS, auth.account, 'broker-link-result', { id: paid.link, token_epoch: paid.token_epoch, status, retry_after_s: retryAfterSeconds(response.headers.get('Retry-After')) });
    if (!event.cost_microdollars) return paid;
    return { ...paid, cost_microdollars: paid.cost_microdollars + event.cost_microdollars, event_cost_microdollars: (paid.event_cost_microdollars || 0) + event.cost_microdollars, balance_microdollars: event.balance_microdollars };
  } catch { return paid; } // Observing a link must never hide the vendor's response.
}

function linkHeaders(paid, response) {
  const headers = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store' };
  if (paid.event_cost_microdollars) headers['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) headers['Retry-After'] = response.headers.get('Retry-After');
  return headers;
}

/**
 * Call the vendor with a paid link's token.
 * @param {object} env
 * @param {object} auth
 * @param {object} paid from payThroughLink, or an earlier exchange's `paid`
 * @param {string} url
 * @param {RequestInit} init
 * @param {number} [timeoutMs]
 * @returns {Promise<{ response: Response, paid: object, headers: object }>} the vendor's answer, the
 *   charge with any link event added, and the DBA-* headers for the caller
 */
export async function linkExchange(env, auth, paid, url, init, timeoutMs = MINUTE) {
  let response;
  try {
    response = await vendorFetch(env)(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw UNREACHABLE[paid.provider]();
  }
  const after = await recordLinkResult(env, auth, paid, response);
  return { response, paid: after, headers: linkHeaders(after, response) };
}

/** The vendor's refusal in the broker's shape: `<vendor>_<status>` and the vendor's own error. */
export async function linkRefusal({ response, paid, headers }) {
  const error = vendorError(paid.provider, response.status, (await response.text()).slice(0, 8192));
  return new Response(JSON.stringify(error.body), { status: error.status, headers: { ...headers, ...JSON_TYPE } });
}

/** The vendor's answer, read whole, with `extra` headers; its refusal when it refused. */
export async function linkAnswer(exchange, extra = {}) {
  const { response, headers } = exchange;
  if (!response.ok) return linkRefusal({ ...exchange, headers: { ...headers, ...extra } });
  return new Response(await response.text(), { status: response.status, headers: { ...headers, ...JSON_TYPE, ...extra } });
}

/** `init` for a call that sends JSON. */
export const jsonInit = (method, headers, body) => ({ method, headers: { ...headers, ...JSON_TYPE }, body: JSON.stringify(body) });

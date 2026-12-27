/**
 * Outbound calls for link adapters: bounded time and size, no redirects, an identifying
 * User-Agent, and vendor answers trimmed to { status, code, message } so nothing a vendor sends
 * (or a token) ends up in logs or responses.
 */
const TIMEOUT_MS = 10000;
export const USER_AGENT = 'devicebasedauth.org-links/1 (+https://devicebasedauth.org)';

/** A refusal from a vendor (4xx/5xx), with its trimmed detail. */
export class VendorError extends Error {
  constructor(status, code, message) { super(message || `vendor answered ${status}`); this.status = status; this.vendorCode = code; }
}

function trim(value, n = 200) { return typeof value === 'string' ? value.replace(/[\p{Cc}]/gu, ' ').slice(0, n) : undefined; }

/**
 * The code and message in a refusal: OAuth errors ({ error, error_description }), Google
 * ({ error: { status, message } }), Anthropic and OpenAI ({ error: { type, message } }) and
 * ElevenLabs ({ detail: { status, message } }).
 */
function refusalIn(body) {
  const e = body?.error ?? body?.detail;
  return { code: typeof e === 'string' ? e : e?.status || e?.type || e?.code, message: body?.error_description || e?.message || '' };
}

/** Call a vendor and parse JSON; throws VendorError on a non-2xx answer or a network failure. */
export async function vendorJson(fetcher, url, init = {}) {
  let response;
  try { response = await fetcher(url, { ...init, redirect: 'manual', headers: { 'User-Agent': USER_AGENT, Accept: 'application/json', ...init.headers }, signal: AbortSignal.timeout(TIMEOUT_MS) }); }
  catch { throw new VendorError(0, 'network', 'The vendor could not be reached'); }
  const text = (await response.text()).slice(0, 65536);
  let body = null;
  try { body = JSON.parse(text); } catch { body = null; }
  if (!response.ok) {
    const { code, message } = refusalIn(body);
    throw new VendorError(response.status, trim(String(code ?? response.status), 80), trim(message));
  }
  return body ?? {};
}

/** POST an application/x-www-form-urlencoded body. */
export function postForm(fetcher, url, fields, headers = {}) {
  return vendorJson(fetcher, url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(Object.entries(fields).filter(([, v]) => v !== undefined)).toString() });
}

/** POST JSON. */
export function postJson(fetcher, url, body, headers = {}) {
  return vendorJson(fetcher, url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
}

/** A whole-seconds lifetime from expires_in (seconds) or expireTime (RFC 3339). */
export function lifetimeOf(answer, now = Date.now()) {
  if (Number.isFinite(answer.expires_in)) return Math.floor(answer.expires_in);
  if (typeof answer.expireTime === 'string') return Math.floor((Date.parse(answer.expireTime) - now) / 1000);
  return 300;
}

export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const JWT_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';

/**
 * JSON transport for the same-origin API. Adds the signed-in user's Authorization (and, for
 * device sign-in, a DPoP proof bound to this exact method and URL) and turns the
 * `{ error, code, ... }` envelope into an ApiError.
 */
import { authHeaders, authMode, handleUnauthorized, nonceChallenge } from './auth.js';

/** An API failure carrying the server's machine-readable code and HTTP status. */
export class ApiError extends Error {
  constructor(message, { code, status, details } = {}) { super(message); this.name = 'ApiError'; this.code = code; this.status = status; this.details = details || {}; }
}

/** A 401 asking for a nonce (DPoP, or a sign-in's round-trip timing), not a bad credential. */
async function isChallenge(response) {
  const body = await response.clone().json().catch(() => null);
  return ['use_dpop_nonce', 'use_rtt_nonce'].includes(body?.code);
}

/** The error a refused call throws, from its JSON body. */
function refusal(status, data) {
  const { error, code, ...details } = data || {};
  return new ApiError(error || data?.error_description || `HTTP ${status}`, { code: code || data?.error || 'http_error', status, details });
}

/**
 * Call the API.
 * @param {string} path e.g. "/api/v1/credentials?status=active"
 * @param {{ method?: string, body?: unknown, auth?: boolean, idempotencyKey?: string, timeoutMs?: number }} [options]
 *   timeoutMs: give up then, for a call made again and again: one that never ends would stop the rest
 * @returns {Promise<any>} parsed JSON; billable responses include cost_microdollars
 */
export async function api(path, { method = 'GET', body, auth = true, idempotencyKey, timeoutMs } = {}) {
  const ends = timeoutMs ? new AbortController() : null;
  const timer = ends && setTimeout(() => ends.abort(new Error(`No answer in ${timeoutMs} ms`)), timeoutMs);
  try { return await request(path, { method, body, auth, idempotencyKey, signal: ends?.signal }); } finally { clearTimeout(timer); }
}

async function request(path, { method, body, auth, idempotencyKey, signal }) {
  const url = new URL(path, location.origin).href;
  const key = idempotencyKey || crypto.randomUUID();
  const signedIn = auth && authMode();
  const send = async () => {
    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['Idempotency-Key'] = key;
    if (auth) Object.assign(headers, await authHeaders(method, url));
    return fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), ...(signal ? { signal } : {}) });
  };
  let response = await send();
  // An account object that just started asks a dashboard device for its DPoP nonce, and a timed
  // challenge (a latency rule, up to 5 samples) for several: send again with each (never a
  // reason to sign out).
  for (let tries = 0; tries < 5 && response.status === 401 && auth && await nonceChallenge(url, response); tries++) response = await send();
  // A revoked dashboard device credential falls back to another sign-in, once; a challenge is not that.
  if (response.status === 401 && auth && !await isChallenge(response) && await handleUnauthorized()) response = await send();
  const text = await response.text();
  let data;
  try { data = text ? JSON.parse(text) : {}; } catch { data = { error: text.slice(0, 200) || `HTTP ${response.status}` }; }
  // `signInEnded`: this browser was signed in until now (its device was revoked), so pages offer the way back.
  if (!response.ok) throw Object.assign(refusal(response.status, data), signedIn && !authMode() ? { signInEnded: true } : {});
  return data;
}

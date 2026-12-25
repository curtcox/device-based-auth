/**
 * The embeddable frame's rules (spec/frame.md §4–§6, §9) as pure functions, so the protocol can be
 * tested without a browser: message limits, requested grants, reuse, the request policy and the
 * response headers an embedder may see.
 */
import { validateGrants, isNarrowing } from '../../verify/src/grants.js';
import { audienceOrigin, isLoopbackAudience, parseAppOrigin } from './origins.js';

const KIB = 1024; const MIB = 1024 * KIB;

/** spec/frame.md §4. */
export const LIMITS = Object.freeze({
  message: MIB, openRequests: 16, openStreams: 4, requestBody: MIB, responseBody: 4 * MIB, chunk: 64 * KIB,
  grants: 16, actions: 16, resources: 64, headers: 16, gateRequests: 8
});

export const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const REQUEST_HEADERS = Object.freeze(['accept', 'content-type', 'idempotency-key', 'if-none-match', 'last-event-id', 'x-dry-run']);
const NEVER_PASSED = new Set(['dpop-nonce', 'www-authenticate', 'set-cookie', 'set-cookie2', 'authorization', 'dpop', 'dba-confirmation', 'access-control-expose-headers']);

/** Fixed text per error code (§9): never a credential, proof, key, URL query or response body. */
export const ERRORS = Object.freeze({
  unknown_type: 'Unknown message type.',
  limit_exceeded: 'A protocol limit was exceeded.',
  not_connected: 'Not connected: send connect first.',
  forbidden_destination: 'The frame does not send requests there.',
  forbidden_header: 'That request header is not allowed.',
  forbidden_action: 'The frame does not ask for that permission.',
  invalid_manifest: 'The app manifest does not match this origin or permission policy.',
  invalid_confirm: 'The proposed periodic confirmation is not valid.',
  consent_declined: 'The person declined.',
  enrollment_expired: 'The approval request expired.',
  gate_denied: 'A gate refused the request.',
  gate_timeout: 'Gave up waiting for a gate to decide.',
  gate_not_found: 'The frame keeps no such gate request for this app.',
  gate_mismatch: 'That is not the request the gate was asked about.',
  revoked: 'This device was revoked.',
  storage_unavailable: 'The browser does not let the frame keep a device here.',
  network_error: 'The request failed before a response arrived.',
  response_too_large: 'The response was larger than the frame buffers.',
  aborted: 'The request was aborted.'
});

/** An error message for the embedder. */
export const frameError = (code, id) => ({ type: 'error', ...(id === undefined ? {} : { id }), code, message: ERRORS[code] });

/**
 * Bytes a structured-clone message would take, counted conservatively (UTF-8 strings, binary
 * byteLength, 8 bytes per number or key). Returns Infinity past the limit, for deep nesting, or for
 * values a message should never carry, so the caller can refuse with limit_exceeded.
 */
export function messageSize(value, limit = LIMITS.message) {
  let total = 0; let nodes = 0;
  const encoder = new TextEncoder();
  const walk = (v, depth) => {
    if (total > limit || ++nodes > 10000 || depth > 16) { total = Infinity; return; }
    if (v === null || v === undefined || typeof v === 'boolean' || typeof v === 'number') { total += 8; return; }
    if (typeof v === 'string') { total += v.length > limit ? Infinity : encoder.encode(v).length; return; }
    if (v instanceof ArrayBuffer) { total += v.byteLength; return; }
    if (ArrayBuffer.isView(v)) { total += v.byteLength; return; }
    if (typeof Blob !== 'undefined' && v instanceof Blob) { total += v.size; return; }
    if (Array.isArray(v)) { for (const item of v) walk(item, depth + 1); return; }
    if (typeof v === 'object') { for (const [k, item] of Object.entries(v)) { total += 8 + k.length; walk(item, depth + 1); } return; }
    total = Infinity;
  };
  walk(value, 0);
  return total;
}

/**
 * §3: read a window message as the binding handshake { dba: "frame", v: 1 } from the parent.
 * Returns null when it is not one (ignore it), { refused: true, port } for a handshake from an
 * origin the frame does not serve (opaque, not https, or not the first ancestor), and otherwise
 * { port, embedder: { origin, development } }.
 */
export function checkBinding(event, { parent, self, ancestorOrigins }) {
  if (!parent || parent === self || event.source !== parent) return null;
  const data = event.data;
  if (!data || typeof data !== 'object' || data.dba !== 'frame' || data.v !== 1) return null;
  const port = event.ports?.[0] ?? null;
  const embedder = parseAppOrigin(event.origin);
  if (!port || !embedder || (ancestorOrigins && ancestorOrigins[0] !== embedder.origin)) return { refused: true, port };
  return { port, embedder };
}

const isPlainObject = v => !!v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
const GRANT_FIELDS = new Set(['audience', 'actions', 'resources', 'limits']);

/** Actions an embedded app may never ask for (§6.1, §10). */
export function forbiddenAction(action) {
  return action.startsWith('dba:') || action.endsWith(':session') || action === 'cronly:secrets:write' || action.includes('*');
}

/** The sole self-origin exception: one exact circle, read-only, at most one cent monthly. */
const circleGrant = (grant, selfAudience) => grant.audience === selfAudience &&
  JSON.stringify(grant.actions) === '["dba:circles:read"]' && grant.resources?.length === 1 &&
  /^gate_[A-Za-z0-9]{8,64}$/.test(grant.resources[0]) && isPlainObject(grant.limits) &&
  Object.keys(grant.limits).join(',') === 'spend_usd_per_month' &&
  Number.isFinite(grant.limits.spend_usd_per_month) && grant.limits.spend_usd_per_month >= 0 && grant.limits.spend_usd_per_month <= 0.01;

/**
 * Check connect.grants (§6.1). Returns { code } when refused, else { aud, grants } in credential
 * form (grants carry no audience; actions are namespaced). `selfAudience` is the frame's own
 * audience (devicebasedauth.org), which an embedder can never reach (§10).
 */
export function checkConnect(requested, { selfAudience = 'devicebasedauth.org' } = {}) {
  if (!Array.isArray(requested) || requested.length < 1 || requested.length > LIMITS.grants) return { code: 'limit_exceeded' };
  const aud = []; const grants = [];
  for (const grant of requested) {
    const checked = checkGrant(grant, selfAudience);
    if (checked.code) return checked;
    if (!aud.includes(grant.audience)) aud.push(grant.audience);
    grants.push(checked.issued);
  }
  if (aud.length > 8) return { code: 'limit_exceeded' };
  return { aud, grants };
}

/** Check one connect grant: { code } when refused, else { issued }, the grant in credential form. */
function checkGrant(grant, selfAudience) {
  if (!isPlainObject(grant) || typeof grant.audience !== 'string' || !Array.isArray(grant.actions)) return { code: 'forbidden_action' };
  // when, where, net and require are the person's to add on the approval page, not the app's.
  if (Object.keys(grant).some(key => !GRANT_FIELDS.has(key))) return { code: 'forbidden_action' };
  if (grant.actions.length < 1 || grant.actions.length > LIMITS.actions) return { code: 'limit_exceeded' };
  if (grant.resources !== undefined && (!Array.isArray(grant.resources) || grant.resources.length > LIMITS.resources)) return { code: 'limit_exceeded' };
  if (!grant.actions.every(a => typeof a === 'string')) return { code: 'forbidden_action' };
  if (!circleGrant(grant, selfAudience) && (grant.audience === selfAudience || grant.actions.some(forbiddenAction))) return { code: 'forbidden_action' };
  // Every audience may have billable actions as far as the frame can tell, so every grant
  // carries a monthly spend cap (§6.1).
  if (!isPlainObject(grant.limits) || grant.limits.spend_usd_per_month === undefined) return { code: 'forbidden_action' };
  const issued = { actions: [...grant.actions], ...(grant.resources ? { resources: [...grant.resources] } : {}), limits: { ...grant.limits } };
  if (validateGrants([issued]).length) return { code: 'forbidden_action' };
  return { issued };
}

/**
 * Does a stored credential payload cover a checked connect (§6.2)? Each requested grant needs one
 * stored grant with the same or wider actions and resources, a spend cap at least as high, and
 * the same use limit; constraints the person added on approval (when, where, net, require) stay.
 */
export function covers(payload, wanted, nowSeconds = Math.floor(Date.now() / 1000)) {
  if (!payload || !(payload.exp > nowSeconds) || !wanted.aud.every(a => payload.aud?.includes(a))) return false;
  if (wanted.manifest && (payload.app?.name !== wanted.app.name || payload.app?.origin !== wanted.app.origin || payload.app?.budget_usd_per_month !== wanted.manifest.budget_usd_per_month)) return false;
  return wanted.grants.every(want => (payload.grants || []).some(have => {
    if (!isNarrowing({ actions: want.actions, resources: want.resources }, { actions: have.actions, resources: have.resources })) return false;
    const haveSpend = have.limits?.spend_usd_per_month; const wantSpend = want.limits?.spend_usd_per_month;
    if (haveSpend !== undefined && !(wantSpend !== undefined && wantSpend <= haveSpend)) return false;
    return have.limits?.uses === undefined || JSON.stringify(have.limits.uses) === JSON.stringify(want.limits?.uses);
  }));
}

function bodyBytes(body) {
  if (body === undefined || body === null) return 0;
  if (typeof body === 'string') return new TextEncoder().encode(body).length;
  if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return body.byteLength;
  if (typeof Blob !== 'undefined' && body instanceof Blob) return body.size;
  return -1;
}

/** The request's URL when it is a string that names one, with no user name or password; else null. */
function destination(value) {
  if (typeof value !== 'string') return null;
  let url;
  try { url = new URL(value); } catch { return null; }
  return url.username || url.password ? null : url;
}

/** Whether the credential's audiences include this origin: over HTTPS, or loopback for a `development` embedder. */
function mayReach(url, { payload, development, selfAudience }) {
  if (url.protocol !== 'https:' && !(development && url.protocol === 'http:')) return false;
  return (payload?.aud || []).some(name => name !== selfAudience && (development || !isLoopbackAudience(name)) && audienceOrigin(name) === url.origin);
}

/** Why a body may not be sent, or null: its size must be known, within the limit, and none on a GET. */
function bodyRefusal(size, method) {
  if (size > LIMITS.requestBody) return 'limit_exceeded';
  return size < 0 || (size > 0 && method === 'GET') ? 'forbidden_destination' : null;
}

/**
 * Check a `request` against the policy (§5.1) for a credential payload. Returns { code } when
 * refused, else { url, method, headers, body } ready for fetch. `development` embedders may also
 * reach audiences registered on a loopback origin.
 */
export function checkRequest(message, { payload, development = false, selfOrigin, selfAudience = 'devicebasedauth.org' }) {
  const method = typeof message.method === 'string' ? message.method.toUpperCase() : '';
  if (!METHODS.includes(method)) return { code: 'forbidden_destination' };
  const url = destination(message.url);
  if (!url) return { code: 'forbidden_destination' };
  if (url.origin === selfOrigin) return checkSelfRequest(message, { url, method, payload, selfOrigin, selfAudience });
  if (!mayReach(url, { payload, development, selfAudience })) return { code: 'forbidden_destination' };
  const headers = checkHeaders(message.headers);
  if (headers.code) return headers;
  const size = bodyBytes(message.body);
  const refused = bodyRefusal(size, method);
  if (refused) return { code: refused };
  return { url: url.href, method, headers: headers.headers, body: size > 0 ? message.body : undefined };
}

/** Accept: application/json, or no headers at all, is all a request to the frame's own origin may send. */
const onlyAcceptJson = headers => headers === undefined || (isPlainObject(headers) && Object.entries(headers).every(([k, v]) => k.toLowerCase() === 'accept' && v === 'application/json'));

/**
 * The frame's own origin answers one request only: GET one circle's policy, for a credential
 * holding the one circle grant on exactly that gate (§10).
 */
function checkSelfRequest(message, { url, method, payload, selfOrigin, selfAudience }) {
  const gate = /^\/api\/v1\/circles\/(gate_[A-Za-z0-9]{8,64})\/policy$/.exec(url.pathname)?.[1];
  const exact = gate && url.href === `${selfOrigin}/api/v1/circles/${gate}/policy` && message.url === url.href;
  const plainGet = method === 'GET' && message.body === undefined && message.stream !== true;
  const granted = () => payload?.aud?.includes(selfAudience) && payload.grants?.some(g => circleGrant({ ...g, audience: selfAudience }, selfAudience) && g.resources[0] === gate);
  if (!exact || !plainGet || !granted() || !onlyAcceptJson(message.headers)) return { code: 'forbidden_destination' };
  return { url: url.href, method, headers: { Accept: 'application/json' }, body: undefined };
}

/** The request headers an embedder may set (§5.1): { code } when refused, else { headers }. */
function checkHeaders(requested) {
  const headers = {};
  if (requested === undefined) return { headers };
  if (!isPlainObject(requested)) return { code: 'forbidden_header' };
  const entries = Object.entries(requested);
  if (entries.length > LIMITS.headers) return { code: 'limit_exceeded' };
  for (const [name, value] of entries) {
    if (!REQUEST_HEADERS.includes(name.toLowerCase()) || typeof value !== 'string' || /[\r\n\0]/.test(value) || value.length > 1024) return { code: 'forbidden_header' };
    headers[name] = value;
  }
  return { headers };
}

/**
 * The response headers an embedder may see (§5.2). The frame only ever fetches other origins, so
 * the browser already limits what it sees to the CORS-safelisted headers (Content-Type,
 * Content-Length, …) and those the audience lists in Access-Control-Expose-Headers (ETag,
 * Retry-After, x-cost-micros, …). Of those, nonces, challenges and cookies are never passed.
 */
export function filterResponseHeaders(headers) {
  const out = {};
  for (const [name, value] of headers) if (!NEVER_PASSED.has(name.toLowerCase())) out[name.toLowerCase()] = value;
  return out;
}

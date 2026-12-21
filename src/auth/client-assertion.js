/**
 * private_key_jwt client authentication (RFC 7523 §2.2, RFC 7521) for Client ID Metadata Document
 * clients that publish a key set (task B17 VX6). ChatGPT's document names private_key_jwt with
 * RS256 and https://chatgpt.com/oauth/jwks.json, and lists "none" too, so DBA takes it as a public
 * client (PKCE binds the code) and verifies an assertion only when one is sent.
 *
 * What a verified assertion buys: the refresh token issued with it is bound to the client's key
 * (`k` in the signed refresh token), so every later refresh must carry a valid assertion too.
 * That matters most for clients with stable (non-rotating) refresh tokens: a copied token alone
 * is useless without ChatGPT's private key. A client that never sends an assertion is unaffected.
 *
 * The token endpoint fetches here only when an assertion is presented, and only the client's own
 * document and key set (same host), each cached per isolate by its max-age; a kid not in the
 * cached set refetches the set at most once a minute.
 */
import { ApiError } from '../utils/errors.js';
import { issuerName } from '../services/issuer.js';
import { cimdClient, fetchCapped } from './cimd.js';
import { MINUTE, HOUR_SECONDS } from '../utils/time.js';

export const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const MAX_LIFETIME_S = HOUR_SECONDS; const SKEW_S = 60; const REFETCH_MS = MINUTE;
const keySets = new Map();

const refuse = message => { throw new ApiError(401, 'invalid_client', message); };
const b64uBytes = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
const b64uJson = s => JSON.parse(new TextDecoder().decode(b64uBytes(s)));

const ALGS = {
  RS256: { import: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, verify: { name: 'RSASSA-PKCS1-v1_5' }, kty: 'RSA' },
  ES256: { import: { name: 'ECDSA', namedCurve: 'P-256' }, verify: { name: 'ECDSA', hash: 'SHA-256' }, kty: 'EC' }
};

/** The client's keys, cached; `fresh` refetches unless fetched in the last minute. */
async function keysFor(env, url, now, fresh = false) {
  const hit = keySets.get(url);
  if (hit && hit.until > now && (!fresh || now - hit.at < REFETCH_MS)) return hit.keys;
  const fetched = await fetchCapped(env, url);
  const keys = Array.isArray(fetched?.body?.keys) ? fetched.body.keys.slice(0, 20) : null;
  if (!keys) return hit?.keys ?? [];
  keySets.set(url, { keys, at: now, until: now + fetched.ttl });
  return keys;
}

/** An assertion's parts: { header, payload, signature, data } (data is what was signed). */
function openAssertion(assertion) {
  const parts = assertion.split('.');
  if (parts.length !== 3) refuse('client_assertion is not a compact JWS');
  try { return { header: b64uJson(parts[0]), payload: b64uJson(parts[1]), signature: parts[2], data: new TextEncoder().encode(`${parts[0]}.${parts[1]}`) }; }
  catch { return refuse('client_assertion is not a JWS'); }
}

/** Refuse claims that are not this client's, for this server, now. */
function checkClaims(env, payload, clientId, now) {
  const t = Math.floor(now / 1000);
  const audiences = [`${new URL(issuerName(env)).origin}/oauth/token`, issuerName(env)];
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (payload.iss !== clientId || payload.sub !== clientId) refuse('client_assertion iss and sub must be the client_id');
  if (!aud.some(a => audiences.includes(a))) refuse('client_assertion aud must be the token endpoint or the issuer');
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= t - SKEW_S || payload.exp > t + MAX_LIFETIME_S + SKEW_S) refuse('client_assertion is expired or lives too long');
  if (payload.nbf !== undefined && !(Number.isSafeInteger(payload.nbf) && payload.nbf <= t + SKEW_S)) refuse('client_assertion is not valid yet');
}

/** The client's published keys an assertion's header may mean; an unknown kid refetches the set. */
async function candidateKeys(env, url, header, now) {
  const { kty } = ALGS[header.alg];
  const pick = keys => keys.filter(k => k.kty === kty && (!k.use || k.use === 'sig') && (!k.alg || k.alg === header.alg) && (header.kid === undefined || k.kid === header.kid));
  const known = pick(await keysFor(env, url, now));
  if (known.length || header.kid === undefined) return known;
  return pick(await keysFor(env, url, now, true));
}

/** Does this key verify the signature? A malformed key does not. */
async function verifiesWith(jwk, alg, signature, data) {
  try {
    const pub = Object.fromEntries(['kty', 'n', 'e', 'crv', 'x', 'y'].filter(f => typeof jwk[f] === 'string').map(f => [f, jwk[f]]));
    const key = await crypto.subtle.importKey('jwk', pub, alg.import, false, ['verify']);
    return await crypto.subtle.verify(alg.verify, key, signature, data);
  } catch { return false; }
}

/**
 * Verify a client assertion for `clientId`. Resolves when valid; throws 401 invalid_client
 * otherwise (a client that sends an assertion must send a valid one).
 * @param {object} env
 * @param {{ clientId: string, type?: string, assertion?: string, now?: number }} args
 */
export async function verifyClientAssertion(env, { clientId, type, assertion, now = Date.now() }) {
  if (type !== ASSERTION_TYPE) refuse(`client_assertion_type must be ${ASSERTION_TYPE}`);
  if (typeof assertion !== 'string' || assertion.length > 8192) refuse('client_assertion is missing or too long');
  const client = await cimdClient(env, clientId, { now });
  if (!client?.assertion) refuse('This client publishes no key set for private_key_jwt');
  const { header, payload, signature: encoded, data } = openAssertion(assertion);
  const alg = ALGS[header.alg];
  if (!alg || header.alg !== client.assertion.alg) refuse(`client_assertion must be signed with ${client.assertion.alg}`);
  checkClaims(env, payload, clientId, now);
  const candidates = await candidateKeys(env, client.assertion.jwks_uri, header, now);
  let signature;
  try { signature = b64uBytes(encoded); } catch { refuse('client_assertion signature is not base64url'); }
  for (const jwk of candidates.slice(0, 5)) if (await verifiesWith(jwk, alg, signature, data)) return;
  refuse('client_assertion signature does not verify against the client\'s keys');
}

/** Tests: forget cached key sets. */
export function clearAssertionKeys() { keySets.clear(); }

/**
 * Client ID Metadata Documents (task B17 VX6; draft-ietf-oauth-client-id-metadata-document, the
 * MCP authorization spec's preferred registration): an `https` URL is the client_id, and DBA
 * fetches the JSON document there for the client's name and redirect URIs. Safeguards: https on
 * port 443 only, no IP-literal or local host names, no redirects, 5-second timeout, 16 KiB cap,
 * `client_id` in the document must equal its URL, public clients only. Documents are cached per
 * isolate by their max-age (60 s to 1 h). Only the authorization step fetches; the token endpoint
 * does only when a client sends a private_key_jwt assertion (src/auth/client-assertion.js: the
 * client's document and its same-host key set, both cached).
 */
import { cleanRedirectUri } from '../api/mcp-oauth.js';
import { knownClientByCimd, redirectsAllowedFor } from './known-clients.js';
import { issuerName } from '../services/issuer.js';
import { localVendorFetch } from '../utils/vendor-fetch.js';
import { HOUR_SECONDS } from '../utils/time.js';

// Tests inject CIMD_FETCH; a local server may route documents to its fake vendors.
const cimdFetch = env => env.CIMD_FETCH || localVendorFetch(env) || fetch;

const MAX_BYTES = 16384;
const TIMEOUT_MS = 5000;
const cache = new Map();

/** Is this client_id a CIMD URL we would fetch? (Cheap shape check; no fetch.) */
export function isCimdClientId(value) {
  if (typeof value !== 'string' || value.length > 512 || !value.startsWith('https://')) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  const host = url.hostname;
  // IP literals and single-label or local names could point inside a network; refuse them.
  if (/^[\d.]+$/.test(host) || host.startsWith('[') || !host.includes('.') || /\.(local|localhost|internal|lan|home|corp|test|invalid)$/.test(host) || host === 'localhost') return false;
  return url.port === '' && !url.username && !url.password && !url.hash && url.pathname !== '/';
}

async function readCapped(response) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const chunks = []; let size = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) { await reader.cancel(); throw new Error('too large'); }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size); let offset = 0;
  for (const c of chunks) { bytes.set(c, offset); offset += c.length; }
  return new TextDecoder().decode(bytes);
}

/**
 * Resolve a CIMD client: { client_id, client_name, redirect_uris, known? } or null when the URL is
 * not acceptable, the document cannot be fetched or does not describe itself.
 * @param {object} env
 * @param {string} clientId
 * @param {{ now?: number }} [options]
 */
export async function cimdClient(env, clientId, { now = Date.now() } = {}) {
  if (!isCimdClientId(clientId)) return null;
  const hit = cache.get(clientId);
  if (hit && hit.until > now) return hit.client;
  let doc; let ttl;
  try {
    // devicebasedauth.org's own documents (/clients/…) come from its static assets: a Worker
    // cannot fetch its own origin.
    const own = env.ASSETS && new URL(clientId).origin === new URL(issuerName(env)).origin;
    const response = own ? await env.ASSETS.fetch(new Request(clientId)) : await cimdFetch(env)(clientId, { redirect: 'manual', headers: { Accept: 'application/json', 'User-Agent': 'devicebasedauth.org-oauth/1' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status !== 200) return null;
    doc = JSON.parse(await readCapped(response));
    const maxAge = Number((response.headers.get('Cache-Control') || '').match(/max-age=(\d+)/)?.[1] ?? 300);
    ttl = Math.min(Math.max(maxAge, 60), HOUR_SECONDS) * 1000;
  } catch { return null; }
  if (!doc || typeof doc !== 'object' || doc.client_id !== clientId) return null;
  // A public client (PKCE). A document that prefers another method but lists "none" among those
  // it supports (ChatGPT's: private_key_jwt, with none) is taken as public; whatever assertion it
  // then sends at the token endpoint is verified when it comes (src/auth/client-assertion.js) and
  // binds the refresh token to the client's key; PKCE is what binds the code either way.
  const method = doc.token_endpoint_auth_method ?? 'none';
  const supported = Array.isArray(doc.token_endpoint_auth_methods_supported) ? doc.token_endpoint_auth_methods_supported : [];
  if (method !== 'none' && !supported.includes('none')) return null;
  let redirects;
  try {
    if (!Array.isArray(doc.redirect_uris) || doc.redirect_uris.length < 1 || doc.redirect_uris.length > 10) return null;
    redirects = [...new Set(doc.redirect_uris.map(cleanRedirectUri))];
  } catch { return null; }
  const known = knownClientByCimd(clientId);
  if (known && !redirectsAllowedFor(known, redirects)) return null;
  const name = known?.name ?? (String(doc.client_name ?? new URL(clientId).hostname).replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 80) || new URL(clientId).hostname);
  const jwksUri = [method, ...supported].includes('private_key_jwt') ? assertionKeysUrl(clientId, doc.jwks_uri) : null;
  const alg = ['RS256', 'ES256'].includes(doc.token_endpoint_auth_signing_alg) ? doc.token_endpoint_auth_signing_alg : 'RS256';
  const client = { client_id: clientId, client_name: name, redirect_uris: redirects, cimd: true, ...(jwksUri ? { assertion: { jwks_uri: jwksUri, alg } } : {}), ...(known ? { known: { id: known.id, vendor: known.vendor, consent: known.consent } } : {}) };
  cache.set(clientId, { client, until: now + ttl });
  return client;
}

/**
 * A private_key_jwt client's key set URL, under the same safeguards as the document and on the
 * document's own host (or a subdomain of it), so a document cannot send DBA to fetch elsewhere.
 */
export function assertionKeysUrl(clientId, jwksUri) {
  if (!isCimdClientId(jwksUri)) return null;
  const host = new URL(clientId).hostname; const keys = new URL(jwksUri).hostname;
  return keys === host || keys.endsWith(`.${host}`) ? jwksUri : null;
}

/**
 * Fetch a JSON document under the CIMD safeguards (https, no redirects, 5 s, 16 KiB): { body, ttl }
 * or null.
 */
export async function fetchCapped(env, url) {
  try {
    const response = await cimdFetch(env)(url, { redirect: 'manual', headers: { Accept: 'application/json', 'User-Agent': 'devicebasedauth.org-oauth/1' }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (response.status !== 200) return null;
    const body = JSON.parse(await readCapped(response));
    const maxAge = Number((response.headers.get('Cache-Control') || '').match(/max-age=(\d+)/)?.[1] ?? 300);
    return { body, ttl: Math.min(Math.max(maxAge, 60), HOUR_SECONDS) * 1000 };
  } catch { return null; }
}

/** Tests: forget cached documents. */
export function clearCimdCache() { cache.clear(); }

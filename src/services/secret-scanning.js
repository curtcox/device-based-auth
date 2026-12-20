/**
 * GitHub secret scanning partner endpoint (task B12 GH8; todo/github_integration.md §12).
 * GitHub posts the secrets it found in public (repositories, gists, issues) whose shape matches a
 * pattern the operator registered for the four sites' keys, signed with one of its published
 * ECDSA P-256 keys. DBA:
 *
 * 1. checks the signature over the raw body (`Github-Public-Key-Identifier`/`-Signature`, a
 *    base64 DER signature; keys from api.github.com/meta/public_keys/secret_scanning, cached);
 * 2. revokes its own keys (`dbak_` API keys, `dbae_` enrollment tokens, `dbag_` agent keys) in the
 *    owning account, which tells the owner, and forwards each sibling's keys to that site in a
 *    `leaked-keys+jwt` signed with DBA's issuer key (packages/verify leaked-keys.js), up to 50 a
 *    request, where the site revokes and notifies the same way;
 * 3. answers GitHub one label per secret it could judge (`token_hash`: SHA-256 hex, never the
 *    secret itself), so GitHub learns which patterns are precise.
 *
 * It costs the operator only (a security service bounded by GitHub's volume; cost-policy.js
 * `secret_scanning`). Behind flag `github_secret_scanning` until the operator enrols (D23).
 */
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { flagEnabled } from '../providers/registry.js';
import { API_KEY_PREFIX } from '../auth/middleware.js';
import { ENROLLMENT_TOKEN_PREFIX } from '../api/enrollment-tokens.js';
import { AGENT_KEY_PREFIX } from './gateway.js';
import { digest, verifyToken } from '../auth/tokens.js';
import { activeSigner, issuerName } from './issuer.js';
import { JOINED_SITES } from './joined.js';
import { joinedEndpoint } from './joined-local-origins.js';
import { LEAKED_KEYS_MAX, LEAKED_KEY_LABELS, signLeakedKeys } from '../../packages/verify/src/leaked-keys.js';
import { HOUR, MINUTE } from '../utils/time.js';

export const GITHUB_SCANNING_KEYS_URL = 'https://api.github.com/meta/public_keys/secret_scanning';
/** Secrets in one GitHub request (GitHub batches; anything beyond is refused whole). */
export const SCAN_MAX_SECRETS = 1000;
const SCAN_MAX_BYTES = 1_048_576;
const KEYS_TTL_MS = HOUR;
const KEYS_REFRESH_MS = MINUTE;

/** Each sibling's key prefixes and the route that takes its leaked-key notices. */
export const LEAKED_KEY_SITES = Object.freeze([
  { site: 'hashbin.org', prefixes: ['hbk_', 'hba_'], path: '/api/dba/leaked-keys' },
  { site: 'cronly.org', prefixes: ['crk_', 'tk_'], path: '/api/dba/leaked-keys' },
  { site: 'subetha.us', prefixes: ['se_'], path: '/v1/dba/leaked-keys' }
]);

const OWN = [
  { prefix: API_KEY_PREFIX, kind: 'api', ids: p => [p.account, p.id] },
  { prefix: ENROLLMENT_TOKEN_PREFIX, kind: 'enrollment', ids: p => [p.account, p.id] },
  { prefix: AGENT_KEY_PREFIX, kind: 'agent', ids: p => [p.a, p.c] }
];

// GitHub's public keys live in this isolate's memory: { at, keys: Map(identifier → CryptoKey) }.
let keyCache = null;

/** Forget cached GitHub keys (tests). */
export function forgetScanningKeys() { keyCache = null; }

const fromBase64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function loadKeys(env, now) {
  const response = await vendorFetch(env)(GITHUB_SCANNING_KEYS_URL, { redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'devicebasedauth.org' } });
  assert(response.ok, 'github_unavailable', 'GitHub\'s secret scanning keys could not be read', 503);
  const list = (await response.json())?.public_keys;
  const keys = new Map();
  for (const entry of Array.isArray(list) ? list : []) {
    if (typeof entry?.key_identifier !== 'string' || typeof entry.key !== 'string') continue;
    try {
      const der = fromBase64(entry.key.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, '').replace(/\s+/g, ''));
      keys.set(entry.key_identifier, await crypto.subtle.importKey('spki', der, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']));
    } catch { /* A key we cannot import verifies nothing. */ }
  }
  keyCache = { at: now, keys };
  return keys;
}

async function githubKey(env, id, now) {
  if (keyCache && now - keyCache.at < KEYS_TTL_MS && (keyCache.keys.has(id) || now - keyCache.at < KEYS_REFRESH_MS)) return keyCache.keys.get(id);
  return (await loadKeys(env, now)).get(id);
}

/** An ASN.1 DER ECDSA signature (SEQUENCE of two INTEGERs) as WebCrypto's 64-byte r‖s, or null. */
export function derToRaw(der) {
  if (der.length < 8 || der[0] !== 0x30 || der[1] !== der.length - 2) return null;
  const out = new Uint8Array(64);
  let at = 2;
  for (const offset of [0, 32]) {
    if (der[at] !== 0x02) return null;
    const len = der[at + 1];
    let int = der.subarray(at + 2, at + 2 + len);
    if (int.length !== len) return null;
    while (int.length > 32 && int[0] === 0) int = int.subarray(1);
    if (int.length > 32) return null;
    out.set(int, offset + 32 - int.length);
    at += 2 + len;
  }
  return at === der.length ? out : null;
}

/** Whether `raw` (the exact body) carries a valid GitHub secret scanning signature. */
export async function verifyScanSignature(env, raw, id, signature, now = Date.now()) {
  if (typeof id !== 'string' || !id || id.length > 200 || typeof signature !== 'string' || signature.length > 400) return false;
  const key = await githubKey(env, id, now);
  if (!key) return false;
  let sig;
  try { sig = derToRaw(fromBase64(signature)); } catch { sig = null; }
  if (!sig) return false;
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, sig, new TextEncoder().encode(raw));
}

/** One of DBA's own secrets: revoked in its account if it is live there; its label. */
async function ownLeak(env, own, secret) {
  const payload = await verifyToken(secret.token, own.prefix, env.TOKEN_SIGNING_KEY, 2048);
  const [account, id] = payload ? own.ids(payload) : [];
  if (typeof account !== 'string' || typeof id !== 'string') return 'false_positive';
  try {
    const done = await rpc(env.ACCOUNTS, account, 'leaked-key', { kind: own.kind, id, hash: await digest(secret.token), url: secret.url });
    return done.label;
  } catch {
    return undefined; // Unjudged: GitHub keeps reporting it, and DBA tries again.
  }
}

/** A sibling's secrets, forwarded in signed notices of up to 50; one label (or undefined) each. */
async function siblingLeaks(env, entry, secrets, now) {
  const site = JOINED_SITES.find(s => s.name === entry.site);
  const url = joinedEndpoint(env, site, `https://${entry.site}${entry.path}`);
  const fetcher = env.JOINED_FETCH || vendorFetch(env);
  const labels = [];
  for (let i = 0; i < secrets.length; i += LEAKED_KEYS_MAX) {
    const chunk = secrets.slice(i, i + LEAKED_KEYS_MAX);
    const jws = await signLeakedKeys({ iss: issuerName(env), aud: entry.site, jti: randomId('leak', 16), iat: Math.floor(now / 1000), keys: chunk.map(s => ({ token: s.token, type: s.type, ...(s.url ? { url: s.url } : {}), ...(s.source ? { source: s.source } : {}) })) }, await activeSigner(env));
    let results;
    try {
      const response = await fetcher(url, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(5000), headers: { 'Content-Type': 'application/jwt' }, body: jws });
      results = response.ok ? (await response.json())?.results : undefined;
    } catch { results = undefined; }
    for (let j = 0; j < chunk.length; j++) {
      const label = Array.isArray(results) && results.length === chunk.length ? results[j]?.label : undefined;
      labels.push(LEAKED_KEY_LABELS.includes(label) ? label : undefined);
    }
  }
  return labels;
}

const hex = async value => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value)))].map(b => b.toString(16).padStart(2, '0')).join('');
const text = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

/** POST /api/v1/github/secret-scanning (PUBLIC; GitHub's signature is the authentication). */
export async function githubSecretScanning(request, env, now = Date.now()) {
  assert(flagEnabled(env, 'github_secret_scanning'), 'not_available', 'Secret scanning reports are not taken yet', 404);
  const raw = await readText(request, SCAN_MAX_BYTES);
  const signed = await verifyScanSignature(env, raw, request.headers.get('Github-Public-Key-Identifier'), request.headers.get('Github-Public-Key-Signature'), now);
  assert(signed, 'invalid_signature', 'Not signed by GitHub secret scanning', 401);
  let secrets;
  try { secrets = JSON.parse(raw); } catch { secrets = null; }
  assert(Array.isArray(secrets) && secrets.length <= SCAN_MAX_SECRETS && secrets.every(s => s && text(s.token, 1024) && text(s.type, 128) && (s.url === undefined || text(s.url, 2048)) && (s.source === undefined || text(s.source, 64))), 'invalid_request', `Expected an array of at most ${SCAN_MAX_SECRETS} { token, type, url, source }`);

  const labels = new Array(secrets.length);
  const bySite = new Map();
  for (const [i, secret] of secrets.entries()) {
    const own = OWN.find(o => secret.token.startsWith(o.prefix));
    if (own) { labels[i] = await ownLeak(env, own, secret); continue; }
    const entry = LEAKED_KEY_SITES.find(e => e.prefixes.some(p => secret.token.startsWith(p)));
    if (!entry) { labels[i] = 'false_positive'; continue; }
    if (!bySite.has(entry)) bySite.set(entry, []);
    bySite.get(entry).push(i);
  }
  for (const [entry, indexes] of bySite) {
    const found = await siblingLeaks(env, entry, indexes.map(i => secrets[i]), now);
    indexes.forEach((index, k) => { labels[index] = found[k]; });
  }
  const answer = [];
  for (const [i, secret] of secrets.entries()) {
    if (labels[i]) answer.push({ token_hash: await hex(secret.token), token_type: secret.type, label: labels[i] });
  }
  return Response.json(answer, { headers: { 'Cache-Control': 'no-store' } });
}

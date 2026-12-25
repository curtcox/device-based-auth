/**
 * The workload issuer (task B17, todo/vendor_integrations.md VX2): `<issuer>/workload`, with its
 * own discovery document and JWKS. Vendors (Google, Entra, Anthropic, OpenAI) trust JWTs it signs,
 * so it signs only what DBA's own code decides: per-link workload tokens and the operator's own
 * client assertions. Never credentials, id_tokens or access tokens, and no user-supplied value in
 * any claim. ES256 by default; RS256 for audiences that need it (Entra trusts only RS256).
 *
 * Keys come from the WORKLOAD_KEYS secret: a JSON list of { kid, alg: "ES256"|"RS256", jwk
 * (private), retired?: true }. The first non-retired key of an algorithm signs; retired keys stay in
 * the JWKS until removed, so two are published during a rotation (docs/ops/workload-issuer.md).
 * Local mode without the secret makes throwaway keys per isolate.
 */
import { signJwt, importAlgJwk, publicKeyJwk } from '../../packages/verify/src/jwt.js';
import { issuerName } from './issuer.js';
import { assert } from '../utils/errors.js';

const WORKLOAD_LIFETIME_S = 300;
// Google limits a federated subject to 127 bytes; every subject DBA makes must fit.
export const MAX_SUBJECT_BYTES = 127;

let cache = { source: undefined, keys: null, signers: new Map() };

async function localKeys() {
  const keys = [];
  for (const [alg, spec] of [['ES256', { name: 'ECDSA', namedCurve: 'P-256' }], ['RS256', { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }]]) {
    const pair = await crypto.subtle.generateKey(spec, true, ['sign', 'verify']);
    keys.push({ kid: `local-workload-${alg.toLowerCase()}`, alg, jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) });
  }
  return keys;
}

/** Does this server have workload keys to sign with (WORKLOAD_KEYS; local mode makes its own)? */
export const workloadIssuerConfigured = env => Boolean(env.WORKLOAD_KEYS) || env.ENVIRONMENT === 'local';

/** The configured workload keys (throws 503 workload_issuer_unconfigured when there are none). */
async function workloadKeys(env) {
  const source = env.WORKLOAD_KEYS ?? (env.ENVIRONMENT === 'local' ? 'local' : '');
  if (cache.source !== source) {
    let keys = [];
    if (source === 'local') keys = await localKeys();
    else { try { keys = JSON.parse(source || '[]'); } catch { keys = []; } }
    const valid = Array.isArray(keys) && keys.length && keys.every(k => typeof k.kid === 'string' && ['ES256', 'RS256'].includes(k.alg) && k.jwk?.d);
    cache = { source, keys: valid ? keys : null, signers: new Map() };
  }
  assert(cache.keys, 'workload_issuer_unconfigured', 'The workload issuer has no keys yet (WORKLOAD_KEYS)', 503);
  return cache.keys;
}

/** `https://devicebasedauth.org/workload` (the local origin + /workload in development). */
export function workloadIssuer(env) { return `${issuerName(env)}/workload`; }

/** The public JWKS: every configured key's public half with kid, alg and use. */
export async function workloadJwks(env) {
  return { keys: (await workloadKeys(env)).map(k => ({ ...publicKeyJwk(k.jwk), kid: k.kid, alg: k.alg, use: 'sig' })) };
}

/** OIDC discovery for the workload issuer (what WIF and FIC setups fetch). */
export function workloadDiscovery(env) {
  const issuer = workloadIssuer(env);
  return { issuer, jwks_uri: `${issuer}/jwks.json`, response_types_supported: ['id_token'], subject_types_supported: ['public'], id_token_signing_alg_values_supported: ['ES256', 'RS256'], claims_supported: ['iss', 'sub', 'aud', 'iat', 'nbf', 'exp', 'jti'] };
}

async function signer(env, alg) {
  const keys = await workloadKeys(env);
  if (!cache.signers.has(alg)) {
    const key = keys.find(k => k.alg === alg && !k.retired);
    assert(key, 'workload_issuer_unconfigured', `The workload issuer has no ${alg} key`, 503);
    cache.signers.set(alg, { kid: key.kid, key: await importAlgJwk(key.jwk, alg) });
  }
  return cache.signers.get(alg);
}

/** The subject of a provider link: `dba:acct:<account>:link:<link id>`. */
export function linkSubject(account, linkId) { return `dba:acct:${account}:link:${linkId}`; }

/** A probe subject nobody's rule may match: `dba:probe:<random>`. */
export function probeSubject() { return `dba:probe:${crypto.randomUUID().replaceAll('-', '')}`; }

/** The operator's own subject at a vendor: `dba:operator:<vendor>`. */
export function operatorSubject(vendor) { return `dba:operator:${vendor}`; }

const SUBJECT = /^dba:(acct:[A-Za-z0-9_-]{1,128}:link:lnk_[0-9A-Z]{16}|probe:[0-9a-f]{32}|operator:[a-z]{2,20})$/;

/**
 * Sign a workload JWT. `sub` must be one of the three DBA-generated forms; `aud` is the one value
 * the vendor's rule expects; lifetime at most five minutes; a fresh `jti` every time.
 * @param {object} env
 * @param {{ sub: string, aud: string, alg?: 'ES256'|'RS256', lifetime?: number, now?: number }} input
 */
export async function mintWorkloadJwt(env, { sub, aud, alg = 'ES256', lifetime = WORKLOAD_LIFETIME_S, now = Date.now() }) {
  if (!SUBJECT.test(sub) || new TextEncoder().encode(sub).length > MAX_SUBJECT_BYTES) throw new Error('not a DBA-generated workload subject');
  if (typeof aud !== 'string' || !aud || aud.length > 400) throw new Error('aud must be one string');
  const s = await signer(env, alg);
  const iat = Math.floor(now / 1000);
  return signJwt({ alg, typ: 'JWT', kid: s.kid }, { iss: workloadIssuer(env), sub, aud, iat, nbf: iat, exp: iat + Math.min(lifetime, WORKLOAD_LIFETIME_S), jti: crypto.randomUUID() }, s.key);
}

/**
 * DBA as a Microsoft Entra External MFA (External Authentication Method) provider (task B15
 * MS12 §12.4; todo/microsoft_integration.md §12.4).
 *
 * Dedicated issuer `<issuer>/entra-mfa` with its own RS256 signing keys and X.509 `x5c` chain
 * (ENTRA_MFA_KEYS; throwaway RS256 key + self-signed X.509 cert in local mode). Never uses DBA's
 * main issuer keys or workload issuer keys. Gated behind `entra_external_mfa`.
 *
 * Flow:
 * 1. Entra redirects/POSTs to `/entra-mfa/authorize` with OIDC implicit `form_post` parameters and
 *    an Entra-signed `id_token_hint`.
 * 2. DBA verifies `id_token_hint` against the tenant's Entra JWKS and maps `(tid, oid)` to an
 *    existing linked DBA account (`RegistryDO identity-account`; never creates an account).
 * 3. The user's enrolled DBA device (holding `dba:approvals:answer`) or a recently verified session
 *    completes `POST /api/v1/entra-mfa/complete` (charged `login`), receiving a signed RS256
 *    `id_token` (`amr: ["hwk"]` or `["pop"]`, `acr: "possessionorinherence"`) and `form_post` HTML.
 */
import { decodeJws, unb64u } from '../../packages/verify/src/jose.js';
import { signJwt, verifyJwt, importAlgJwk, publicKeyJwk } from '../../packages/verify/src/jwt.js';
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { flagEnabled } from '../providers/registry.js';
import { issuerName } from './issuer.js';
import { issuerJwks } from './oidc-keys.js';
import { signToken, verifyToken } from '../auth/tokens.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { concat, tlv, seq, set, octets, bits, utf8, bool, explicit, integer, oid, time } from './der.js';
import { HOUR_SECONDS } from '../utils/time.js';

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CHALLENGE_PREFIX = 'emfa_';
const CHALLENGE_LIFETIME_S = 300;
const ID_TOKEN_LIFETIME_S = 300;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const ENTRA_HOSTS = new Set(['login.microsoftonline.com', 'login.microsoftonline.us']);
const RS256_SIG_ALG = seq(oid('1.2.840.113549.1.1.11'), tlv(0x05, new Uint8Array()));
const RSA_KEY_ALG = seq(oid('1.2.840.113549.1.1.1'), tlv(0x05, new Uint8Array()));

let keyCache = { source: undefined, keys: null, signers: new Map() };

function toBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Build a self-signed RSA-SHA256 X.509 certificate DER for a local RS256 JWK (for JWKS x5c). */
async function selfSignedRsaCertDer(jwk, privateKey, cn) {
  const pubKey = seq(integer(unb64u(jwk.n)), integer(unb64u(jwk.e)));
  const spki = seq(RSA_KEY_ALG, bits(pubKey));
  const serial = concat(Uint8Array.of(0x01), crypto.getRandomValues(new Uint8Array(15)));
  const dn = seq(set(seq(oid('2.5.4.10'), utf8('devicebasedauth.org'))), set(seq(oid('2.5.4.3'), utf8(cn))));
  const tbs = seq(
    explicit(0, integer(Uint8Array.of(2))), integer(serial), RS256_SIG_ALG, dn,
    seq(time(Date.UTC(2026, 0, 1)), time(Date.UTC(2036, 0, 1))), dn, spki,
    explicit(3, seq(seq(oid('2.5.29.19'), bool(true), octets(seq()))))
  );
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, privateKey, tbs));
  return seq(tbs, RS256_SIG_ALG, bits(sig));
}

async function localEntraMfaKeys() {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true, ['sign', 'verify']
  );
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const der = await selfSignedRsaCertDer(jwk, pair.privateKey, 'devicebasedauth.org entra-mfa local');
  return [{ kid: 'local-entra-mfa-rs256', alg: 'RS256', jwk, x5c: [toBase64(der)] }];
}

/** Dedicated RS256 signing keys for `/entra-mfa` (never DBA's main or workload keys). */
async function entraMfaKeys(env) {
  const source = env.ENTRA_MFA_KEYS ?? (env.ENVIRONMENT === 'local' ? 'local' : '');
  if (keyCache.source !== source) {
    let list = [];
    if (source === 'local') list = await localEntraMfaKeys();
    else { try { list = JSON.parse(source || '[]'); } catch { list = []; } }
    const valid = Array.isArray(list) && list.length > 0 && list.every(k =>
      typeof k.kid === 'string' && k.jwk?.kty === 'RSA' && k.jwk?.d && Array.isArray(k.x5c) && k.x5c.length > 0
    );
    keyCache = { source, keys: valid ? list : null, signers: new Map() };
  }
  assert(keyCache.keys, 'entra_mfa_unconfigured', 'Entra External MFA signing keys are not configured (ENTRA_MFA_KEYS)', 503);
  return keyCache.keys;
}

const entraMfaIssuer = env => `${issuerName(env)}/entra-mfa`;

function requireEnabled(env) {
  assert(flagEnabled(env, 'entra_external_mfa'), 'provider_not_available', 'Entra External MFA is not enabled yet (flag entra_external_mfa)', 503);
}

/** `GET /entra-mfa/.well-known/openid-configuration` */
export function entraMfaDiscovery(env) {
  requireEnabled(env);
  const issuer = entraMfaIssuer(env);
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    jwks_uri: `${issuer}/jwks.json`,
    response_types_supported: ['id_token'],
    response_modes_supported: ['form_post'],
    subject_types_supported: ['public'],
    id_token_signing_alg_values_supported: ['RS256'],
    claims_supported: ['iss', 'sub', 'aud', 'exp', 'iat', 'nonce', 'amr', 'acr']
  };
}

/** `GET /entra-mfa/jwks.json` — RS256 public keys with X.509 `x5c` required by Entra EAM. */
export async function entraMfaJwks(env) {
  requireEnabled(env);
  const keys = await entraMfaKeys(env);
  return { keys: keys.map(k => ({ ...publicKeyJwk(k.jwk), kid: k.kid, alg: 'RS256', use: 'sig', x5c: k.x5c })) };
}

function cleanRedirectUri(raw, env) {
  assert(typeof raw === 'string' && raw.length >= 8 && raw.length <= 2048, 'invalid_redirect_uri', 'redirect_uri is required');
  let url;
  try { url = new URL(raw); } catch { assert(false, 'invalid_redirect_uri', 'redirect_uri is not a valid URL'); }
  const isLocal = env.ENVIRONMENT === 'local' && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  const isEntra = url.protocol === 'https:' && ENTRA_HOSTS.has(url.hostname);
  assert(isEntra || isLocal, 'invalid_redirect_uri', 'redirect_uri must be on login.microsoftonline.com');
  assert(!url.username && !url.password && !url.hash, 'invalid_redirect_uri', 'redirect_uri must not contain credentials or a fragment');
  return url.toString();
}

async function readAuthParams(request) {
  if (request.method === 'GET') return Object.fromEntries(new URL(request.url).searchParams.entries());
  const ct = (request.headers.get('Content-Type') || '').toLowerCase();
  if (ct.includes('application/json')) return readJson(request, 32 * 1024);
  const text = await request.text();
  assert(text.length <= 32 * 1024, 'payload_too_large', 'Authorization request body is too large', 413);
  return Object.fromEntries(new URLSearchParams(text).entries());
}

/** The user Entra's id_token_hint names, once its tenant issuer, signature and audience check out. */
async function openIdTokenHint(hintRaw, clientId, env) {
  let decoded;
  try { decoded = decodeJws(hintRaw, 16_384); } catch { assert(false, 'invalid_id_token_hint', 'id_token_hint is not a valid JWT'); }
  const tid = String(decoded.payload.tid || '').toLowerCase();
  assert(GUID.test(tid), 'invalid_id_token_hint', 'id_token_hint missing valid tid');
  const iss = String(decoded.payload.iss || '');
  const validIss = [`https://login.microsoftonline.com/${tid}/v2.0`, `https://login.microsoftonline.us/${tid}/v2.0`];
  assert(validIss.includes(iss), 'invalid_id_token_hint', 'id_token_hint issuer is not a recognised Microsoft Entra tenant issuer', 401);

  const jwks = await issuerJwks(iss, { fetcher: vendorFetch(env), kid: decoded.header.kid });
  let claims;
  try {
    ({ payload: claims } = await verifyJwt(hintRaw, jwks, { issuer: iss, audience: clientId, algs: ['RS256'], maxLifetime: 2 * HOUR_SECONDS }));
  } catch (err) {
    assert(false, 'invalid_id_token_hint', `id_token_hint rejected (${err.code || err.message})`, 401);
  }
  const oid = String(claims.oid || '').toLowerCase();
  const sub = String(claims.sub || '');
  assert(GUID.test(oid) && sub.length >= 1 && sub.length <= 255, 'invalid_id_token_hint', 'id_token_hint missing oid or sub', 401);
  return { tid, oid, sub };
}

/**
 * `GET|POST /entra-mfa/authorize`: verify Entra's `id_token_hint`, look up the linked DBA account
 * for `microsoft|<tid>|<oid>`, and issue a short-lived `emfa_` challenge ticket.
 */
export async function entraMfaAuthorize(request, env) {
  requireEnabled(env);
  const params = await readAuthParams(request);
  assert(params.response_type === 'id_token', 'unsupported_response_type', 'response_type must be id_token');
  assert(params.response_mode === 'form_post', 'invalid_request', 'response_mode must be form_post');
  const scopes = String(params.scope || '').split(/\s+/).filter(Boolean);
  assert(scopes.includes('openid'), 'invalid_scope', 'scope must include openid');
  const clientId = String(params.client_id || '').trim();
  if (env.ENTRA_MFA_CLIENT_ID) {
    assert(clientId === env.ENTRA_MFA_CLIENT_ID, 'invalid_client', 'client_id does not match ENTRA_MFA_CLIENT_ID', 401);
  } else {
    assert(env.ENVIRONMENT === 'local' && GUID.test(clientId), 'entra_mfa_unconfigured', 'ENTRA_MFA_CLIENT_ID is not configured', 503);
  }
  const redirectUri = cleanRedirectUri(params.redirect_uri, env);
  const state = String(params.state || '');
  const nonce = String(params.nonce || '');
  assert(state.length >= 1 && state.length <= 1024, 'invalid_request', 'state is required');
  assert(nonce.length >= 1 && nonce.length <= 1024, 'invalid_request', 'nonce is required');
  const hintRaw = String(params.id_token_hint || '').trim();
  assert(hintRaw.length >= 20 && hintRaw.length <= 16_384, 'invalid_request', 'id_token_hint is required');

  const { tid, oid, sub } = await openIdTokenHint(hintRaw, clientId, env);
  const key = `microsoft|${tid}|${oid}`;
  const { account } = await rpc(env.REGISTRY, 'global', 'identity-account', { key });
  assert(account, 'identity_not_linked', 'No devicebasedauth.org account is linked to this Microsoft Entra user', 403);

  const nowS = Math.floor(Date.now() / 1000);
  const exp = nowS + CHALLENGE_LIFETIME_S;
  const challenge = await signToken(CHALLENGE_PREFIX, {
    account, sub, oid, tid, aud: clientId, nonce, state, redirect_uri: redirectUri, iat: nowS, exp
  }, env.TOKEN_SIGNING_KEY);

  return Response.json({
    challenge, account, tid, oid, expires_in: CHALLENGE_LIFETIME_S,
    complete_url: '/api/v1/entra-mfa/complete', cost_microdollars: 0
  }, { headers: { 'Cache-Control': 'no-store' } });
}

const escapeHtml = s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Auto-submitting OIDC `form_post` HTML page posting `id_token` and `state` back to Entra. */
function buildFormPostHtml(redirectUri, idToken, state) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Returning to Microsoft Entra</title></head><body><form id="mfa" method="post" action="${escapeHtml(redirectUri)}"><input type="hidden" name="id_token" value="${escapeHtml(idToken)}"><input type="hidden" name="state" value="${escapeHtml(state)}"><noscript><button type="submit">Continue</button></noscript></form><script>document.getElementById("mfa").submit();</script></body></html>`;
}

/**
 * `POST /api/v1/entra-mfa/complete`: complete an Entra External MFA challenge with the owner's
 * enrolled DBA device (holding `dba:approvals:answer`) or recently verified session, minting the
 * RS256 `id_token` (`amr: ["hwk"]`|`["pop"]`, `acr: "possessionorinherence"`) and `form_post` HTML.
 */
const HW_PROTECTIONS = new Set(['tpm', 'secure-enclave', 'strongbox', 'tee', 'hardware', 'android-keystore', 'apple-app-attest']);

export async function entraMfaComplete(request, env, auth) {
  requireEnabled(env);
  let amr;
  if (auth.kind === 'device') {
    const allowed = auth.device?.payload?.grants?.some(g => g.actions?.includes('dba:approvals:answer') || g.actions?.includes('dba:*'));
    assert(allowed, 'insufficient_scope', 'Completing Entra External MFA requires a device holding dba:approvals:answer', 403);
    const dev = auth.device?.payload?.device;
    amr = Boolean(dev?.attestation) || HW_PROTECTIONS.has(dev?.key_protection) ? ['hwk'] : ['pop'];
  } else {
    assert(auth.session, 'forbidden', 'Use an enrolled DBA device or an interactive DBA session to complete Entra External MFA', 403);
    requireRecentSignIn(auth, 'complete Microsoft Entra External MFA');
    amr = ['pop'];
  }

  const body = await readJson(request, 8192);
  const rawChallenge = String(body.challenge || '').trim();
  const challenge = await verifyToken(rawChallenge, CHALLENGE_PREFIX, env.TOKEN_SIGNING_KEY, 4096);
  const nowS = Math.floor(Date.now() / 1000);
  assert(challenge && challenge.exp > nowS, 'invalid_challenge', 'Entra External MFA challenge is invalid or expired', 400);
  assert(challenge.account === auth.account, 'forbidden', 'This Entra External MFA challenge belongs to another account', 403);

  const keys = await entraMfaKeys(env);
  const active = keys.find(k => !k.retired);
  assert(active, 'entra_mfa_unconfigured', 'No active Entra External MFA signing key', 503);
  if (!keyCache.signers.has(active.kid)) {
    keyCache.signers.set(active.kid, await importAlgJwk(active.jwk, 'RS256'));
  }

  const charged = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'login', amount: price('login'), aggregate: true });
  const idToken = await signJwt(
    { alg: 'RS256', typ: 'JWT', kid: active.kid, x5c: active.x5c },
    {
      iss: entraMfaIssuer(env),
      sub: challenge.sub,
      aud: challenge.aud,
      nonce: challenge.nonce,
      iat: nowS,
      exp: nowS + ID_TOKEN_LIFETIME_S,
      amr,
      acr: 'possessionorinherence'
    },
    keyCache.signers.get(active.kid)
  );

  return Response.json({
    id_token: idToken,
    state: challenge.state,
    redirect_uri: challenge.redirect_uri,
    amr,
    acr: 'possessionorinherence',
    form_post_html: buildFormPostHtml(challenge.redirect_uri, idToken, challenge.state),
    cost_microdollars: charged.charged,
    balance_microdollars: charged.balance_microdollars
  }, { headers: { 'Cache-Control': 'no-store' } });
}

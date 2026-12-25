/**
 * Anthropic Linked billing (task B17 VX10, B13 AN7; todo/anthropic_integration.md §11.1–11.4):
 * DBA's Claude Platform OAuth app (authenticated by WIF `dba:operator:anthropic`, no static client
 * secret) links a user's Claude Console organization via PAR + PKCE (`billing:attribution
 * offline_access`) so Messages calls run in the operator's org while billing the customer's org
 * (`anthropic-user-profile-id`, `billing_policy.bill_to: "user_profile"`, beta header
 * `user-profiles-billing-2026-10-01`). Behind the `anthropic_linked_billing` flag (waits on D26).
 */
import { assert } from '../utils/errors.js';
import { flagEnabled } from '../providers/registry.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { mintWorkloadJwt, operatorSubject, workloadIssuerConfigured } from './workload-issuer.js';
import { operatorToken } from './broker-operator.js';
import { vendorUserId } from './broker.js';
import { b64u } from '../../packages/verify/src/jose.js';
import { DAY, MINUTE } from '../utils/time.js';

export const LINKED_BILLING_BETA = 'user-profiles-billing-2026-10-01';
export const LINKED_BILLING_ISSUER = 'https://identity.anthropic.com/users';
export const LINKED_BILLING_AUDIENCE = 'https://identity.anthropic.com';
const LINKED_BILLING_SCOPE = 'billing:attribution offline_access';
export const LINKED_BILLING_STATE_MS = 10 * MINUTE;
export const LINKED_BILLING_CHECK_INTERVAL_MS = DAY;
export const LINKED_BILLING_DISCLOSURE = 'Requests billed through Claude Linked billing run in devicebasedauth.org\'s Anthropic organization under its data-retention settings while billing your linked Claude organization. If you need your own ZDR/HIPAA/CMEK terms, turn on Require ZDR/HIPAA in Settings and use an Anthropic workload link instead.';
const USER_PROFILE_ID = /^uprof_[A-Za-z0-9_-]{4,128}$/;
const CONNECTION_ID = /^ocon_[A-Za-z0-9_-]{4,128}$/;

const CLIENT_ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const ORG_ID = /^[A-Za-z0-9_-]{4,128}$/;
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';

function operatorAnthropicTarget(env) {
  try {
    const all = JSON.parse(env.DBA_OPERATOR_PAYERS || '{}');
    return all && typeof all.anthropic === 'object' && all.anthropic?.organization_id ? all.anthropic : null;
  } catch { return null; }
}

/** True when the `anthropic_linked_billing` flag is enabled. */
export const linkedBillingEnabled = env => flagEnabled(env, 'anthropic_linked_billing');

/** True when all operator bindings needed for Linked billing are configured. */
export function linkedBillingConfigured(env) {
  return Boolean(env.ANTHROPIC_OAUTH_CLIENT_ID && env.GATE_SEALING_KEYS && workloadIssuerConfigured(env) && operatorAnthropicTarget(env));
}

/** True when Linked billing is both enabled and configured. */
export const linkedBillingOffered = env => linkedBillingEnabled(env) && linkedBillingConfigured(env);

/** Validate or default the OAuth redirect URI (must be on APP_ORIGIN). */
export function linkedBillingRedirectUri(env, requested) {
  const fallback = `${env.APP_ORIGIN}/claude/linked`;
  if (requested === undefined || requested === null || requested === '') return fallback;
  assert(typeof requested === 'string' && requested.length <= 512, 'invalid_redirect_uri', 'redirect_uri must be a URL on this site');
  let parsed;
  try { parsed = new URL(requested); } catch { assert(false, 'invalid_redirect_uri', 'redirect_uri must be a valid URL'); }
  assert(parsed.origin === env.APP_ORIGIN && (parsed.pathname === '/claude/linked' || parsed.pathname === '/dashboard.html'), 'invalid_redirect_uri', `redirect_uri must be ${fallback} or ${env.APP_ORIGIN}/dashboard.html`);
  return parsed.toString();
}

/** Compute S256 PKCE code_challenge from a verifier string. */
export async function pkceChallenge(verifier) {
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

async function clientAssertion(env, now = Date.now()) {
  return mintWorkloadJwt(env, { sub: operatorSubject('anthropic'), aud: LINKED_BILLING_AUDIENCE, alg: 'ES256', now });
}

function formPost(params) {
  return {
    method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json', 'User-Agent': UA },
    body: new URLSearchParams(params).toString()
  };
}

const safeJson = res => res.json().catch(() => ({}));

/** Create (once per account) or reuse an Anthropic user profile (`uprof_…`). */
export async function ensureUserProfile(env, account, existingProfileId, now = Date.now()) {
  if (existingProfileId && USER_PROFILE_ID.test(existingProfileId)) return existingProfileId;
  const operator = await operatorToken(env, 'claude', now);
  const externalId = await vendorUserId(env.TOKEN_SIGNING_KEY, 'anthropic', account);
  let res;
  try {
    res = await vendorFetch(env)('https://api.anthropic.com/v1/user_profiles', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(15_000),
      headers: { Authorization: `Bearer ${operator.access_token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': LINKED_BILLING_BETA, 'Content-Type': 'application/json', 'User-Agent': UA },
      body: JSON.stringify({ external_id: externalId })
    });
  } catch {
    assert(false, 'anthropic_unreachable', 'Anthropic could not be reached while creating a user profile', 502);
  }
  const data = await safeJson(res);
  assert(res.ok && typeof data.id === 'string' && USER_PROFILE_ID.test(data.id), 'anthropic_profile_failed', `Anthropic refused to create a user profile (HTTP ${res.status})`, 502);
  return data.id;
}

/** Send a Pushed Authorization Request (PAR) for Linked billing, authenticated by WIF. */
export async function startLinkedBillingPar(env, { userProfileId, redirectUri, state, challenge }, now = Date.now()) {
  const assertion = await clientAssertion(env, now);
  let res;
  try {
    res = await vendorFetch(env)('https://identity.anthropic.com/oauth/par', formPost({
      client_id: env.ANTHROPIC_OAUTH_CLIENT_ID,
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: assertion,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope: LINKED_BILLING_SCOPE,
      connection_type: 'organization_shared',
      connection_auth_target: 'platform',
      user_profile_id: userProfileId,
      code_challenge: challenge,
      code_challenge_method: 'S256',
      state
    }));
  } catch {
    assert(false, 'anthropic_unreachable', 'Anthropic identity service could not be reached', 502);
  }
  const data = await safeJson(res);
  assert(res.ok && typeof data.request_uri === 'string' && data.request_uri.length <= 512, 'anthropic_par_failed', `Anthropic refused the authorization request (${data.error || `HTTP ${res.status}`})`, 502);
  const url = new URL('https://identity.anthropic.com/oauth/authorize');
  url.search = new URLSearchParams({ client_id: env.ANTHROPIC_OAUTH_CLIENT_ID, request_uri: data.request_uri }).toString();
  return { authorize_url: url.toString(), request_uri: data.request_uri };
}

/** Exchange the authorization code for a Linked billing connection (`ocon_…`) and refresh token. */
export async function exchangeLinkedBillingCode(env, { code, verifier, redirectUri }, now = Date.now()) {
  const assertion = await clientAssertion(env, now);
  let res;
  try {
    res = await vendorFetch(env)('https://identity.anthropic.com/oauth/token', formPost({
      grant_type: 'authorization_code',
      client_id: env.ANTHROPIC_OAUTH_CLIENT_ID,
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: assertion,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri
    }));
  } catch {
    assert(false, 'anthropic_unreachable', 'Anthropic token endpoint could not be reached', 502);
  }
  const data = await safeJson(res);
  assert(res.ok && typeof data.connection_id === 'string' && CONNECTION_ID.test(data.connection_id) && typeof data.refresh_token === 'string' && data.refresh_token.length >= 8,
    'anthropic_exchange_failed', `Anthropic refused the Linked billing code exchange (${data.error || `HTTP ${res.status}`})`, 502);
  const orgId = typeof data.organization_id === 'string' && ORG_ID.test(data.organization_id) ? data.organization_id : null;
  return { connection_id: data.connection_id, organization_id: orgId, refresh_token: data.refresh_token };
}

/** Check whether a Linked billing connection is still active at Anthropic. */
export async function checkLinkedBillingConnection(env, { userProfileId, connectionId }, now = Date.now()) {
  let operator;
  try { operator = await operatorToken(env, 'claude', now); }
  catch { return { ok: false, transient: true, code: 'operator_unavailable', message: 'Operator Anthropic token unavailable' }; }
  let res;
  try {
    res = await vendorFetch(env)(`https://api.anthropic.com/v1/user_profiles/${encodeURIComponent(userProfileId)}/connections/${encodeURIComponent(connectionId)}`, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${operator.access_token}`, 'anthropic-version': '2023-06-01', 'anthropic-beta': LINKED_BILLING_BETA, Accept: 'application/json', 'User-Agent': UA }
    });
  } catch {
    return { ok: false, transient: true, code: 'anthropic_unreachable', message: 'Anthropic could not be reached during health check' };
  }
  const data = await safeJson(res);
  if (res.ok && (data.status === undefined || data.status === 'active' || data.active === true)) {
    return { ok: true, status: 'active' };
  }
  if (res.status >= 500 || res.status === 429) {
    return { ok: false, transient: true, code: `anthropic_${res.status}`, message: `Anthropic answered HTTP ${res.status}` };
  }
  const reason = data?.error?.type || data?.status || `http_${res.status}`;
  return { ok: false, transient: false, code: String(reason).slice(0, 80), message: `Linked billing connection is no longer active (${reason})` };
}

/** Best-effort revocation of a Linked billing refresh token on disconnect. */
export async function revokeLinkedBillingToken(env, refreshToken, now = Date.now()) {
  if (!refreshToken) return;
  try {
    const assertion = await clientAssertion(env, now);
    await vendorFetch(env)('https://identity.anthropic.com/oauth/revoke', formPost({
      client_id: env.ANTHROPIC_OAUTH_CLIENT_ID,
      client_assertion_type: CLIENT_ASSERTION_TYPE,
      client_assertion: assertion,
      token: refreshToken,
      token_type_hint: 'refresh_token'
    }));
  } catch { /* best-effort revocation */ }
}

/** The error type and message in a provider's answer; empty strings when it has none. */
function providerErrorText(rawText) {
  let detail;
  try { detail = JSON.parse(rawText); } catch { detail = {}; }
  const type = String(detail?.error?.type || detail?.error?.code || detail?.code || '').toLowerCase();
  const message = String(detail?.error?.message || detail?.message || '').slice(0, 200);
  return { type, message };
}

/**
 * Inspect an Anthropic error response on a Linked billing Messages call. Returns a transition
 * descriptor when the user's organization revoked billing authorization or hit its spend cap,
 * or null for ordinary caller errors.
 */
export function classifyLinkedBillingError(status, rawText) {
  const { type, message } = providerErrorText(rawText);
  if (type === 'user_profile_billing_not_authorized' || message.toLowerCase().includes('user_profile_billing_not_authorized')) {
    return { event_kind: 'link_failed', code: 'user_profile_billing_not_authorized', message: message || 'Your Claude organization is no longer authorized for Linked billing; reconnect it on the Sites page.' };
  }
  if (status === 402 || type === 'billing_limit_exceeded' || type === 'spend_limit_exceeded') {
    return { event_kind: 'link_limited', code: type || 'spend_limit_reached', message: message || 'Your Claude organization reached its Linked billing spend limit.' };
  }
  return null;
}

/** Headers for an Anthropic Messages request billed through Linked billing. */
export function linkedBillingHeaders(accessToken, userProfileId, request) {
  const asked = request.headers.get('anthropic-version');
  const version = asked && /^\d{4}-\d{2}-\d{2}$/.test(asked) ? asked : '2023-06-01';
  return {
    Authorization: `Bearer ${accessToken}`,
    'anthropic-version': version,
    'anthropic-beta': LINKED_BILLING_BETA,
    'anthropic-user-profile-id': userProfileId,
    'Content-Type': 'application/json'
  };
}

/** Request body for an Anthropic Messages request billed through Linked billing. */
export function linkedBillingBody(body) {
  return { ...body, billing_policy: { bill_to: 'user_profile' } };
}

import { assert, readJson } from '../utils/errors.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { trustAdapter, TRUST_ADAPTERS } from '../providers/trust/index.js';
import { issuerJwks } from '../services/oidc-keys.js';
import { issueCredential, validateIssue, allocateStatus } from '../services/credentials.js';
import { signAccessToken } from '../../packages/verify/src/issuer.js';
import { actionNamespace } from '../../packages/verify/src/grants.js';
import { issuerName, activeSigner } from '../services/issuer.js';
import { decodeJws, sha256b64u } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { HOUR_SECONDS } from '../utils/time.js';

const WORKLOAD_LIFETIME = Object.freeze({ min: 300, max: HOUR_SECONDS, default: 900 });
/** The bearer form (curl-only steps, Apps Script): one audience, at most five minutes, no key. */
const BEARER_SECONDS = 300;
const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const POLICY_ID = /^wtp_[0-9A-Z]{16}$/;
const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const JWT_TYPES = ['urn:ietf:params:oauth:token-type:jwt', 'urn:ietf:params:oauth:token-type:id_token'];

/**
 * Workload trust policies (task B17 VX5): GET lists them (or one); POST creates one (a
 * takeover-sensitive change: recent sign-in, security notice, trust_change price); DELETE removes
 * one. The policy id is also indexed in the registry so the public exchange can find its account.
 */
export async function trustPolicies(route, request, env, auth) {
  const id = route.params.id;
  assert(id === undefined || POLICY_ID.test(id), 'not_found', 'Trust policy not found', 404);
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, auth.account, 'get-trust-policy', { id }) : rpc(env.ACCOUNTS, auth.account, 'list-trust-policies');
  if (request.method === 'DELETE') {
    requireRecentSignIn(auth, 'remove a trust policy', 'trust_policy_remove');
    return removePolicy(env, auth.account, id);
  }
  requireRecentSignIn(auth, 'add a trust policy', 'trust_policy_add');
  return createPolicy(env, auth.account, await cleanPolicy(env, await readJson(request, 64 * 1024), auth.account));
}

/** Add a cleaned policy. An id already used is that policy, made by an attempt that stopped part way. */
export async function createPolicy(env, account, input, policyId = randomId('wtp')) {
  // A policy that allows the bearer form gets one service record with a status bit: its tokens
  // carry that record's cid, so deleting the policy (or revoking the record) ends them all.
  const status = input.bearer_allowed ? await allocateStatus(env) : null;
  await rpc(env.REGISTRY, 'global', 'trust-policy-index', { id: policyId, account });
  try { return await rpc(env.ACCOUNTS, account, 'create-trust-policy', { input, id: policyId, status, price: price('trust_change') }); }
  catch (error) { await rpc(env.REGISTRY, 'global', 'trust-policy-unindex', { id: policyId, account }); throw error; }
}

/** Remove a policy and its place in the registry; `gone` when only the second is left to do. */
export async function removePolicy(env, account, id, { gone = false } = {}) {
  const result = gone ? { deleted: true, id } : await rpc(env.ACCOUNTS, account, 'delete-trust-policy', { id });
  await rpc(env.REGISTRY, 'global', 'trust-policy-unindex', { id, account });
  return result;
}

export const POLICY_FIELDS = Object.freeze(['kind', 'name', 'match', 'aud', 'grants', 'token_lifetime_s', 'bearer_allowed']);

/** Check a policy as asked for and answer it as it would be stored. */
export async function cleanPolicy(env, body, account) {
  const adapter = trustAdapter(body.kind);
  assert(adapter, 'invalid_policy', `kind must be one of ${Object.keys(TRUST_ADAPTERS).join(', ')}`);
  const name = String(body.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100);
  assert(name, 'invalid_policy', 'name is required');
  const lifetime = body.token_lifetime_s ?? WORKLOAD_LIFETIME.default;
  assert(Number.isSafeInteger(lifetime) && lifetime >= WORKLOAD_LIFETIME.min && lifetime <= WORKLOAD_LIFETIME.max, 'invalid_policy', `token_lifetime_s must be ${WORKLOAD_LIFETIME.min}–${WORKLOAD_LIFETIME.max}`);
  // The grants must be issuable as they are, so a policy never fails at exchange time for a reason
  // its owner could have been told now. dba:* actions are not offered to workloads.
  const { aud, grants } = await validateIssue(env, { aud: body.aud, grants: body.grants, lifetime_seconds: lifetime }, account);
  assert(grants.every(g => g.actions.every(a => a !== '*' && !a.startsWith('dba:'))), 'invalid_policy', 'Workloads cannot be granted devicebasedauth.org (dba:) actions');
  // A workload acts for a job, not a person: it never carries the owner's linked identities.
  assert(grants.every(g => g.require?.subject === undefined), 'invalid_policy', 'Workload grants cannot use require.subject');
  assert(body.bearer_allowed === undefined || typeof body.bearer_allowed === 'boolean', 'invalid_policy', 'bearer_allowed must be true or false');
  const match = adapter.cleanMatch(body, { grants });
  adapter.assertAvailable?.(match, env);
  return { kind: adapter.kind, name, match, aud, grants, token_lifetime_s: lifetime, bearer_allowed: body.bearer_allowed === true };
}

/**
 * POST /api/v1/workload/token (PUBLIC; RFC 8693 shape): a workload's own OIDC token and a fresh
 * public key in, a workload credential bound to that key out. The token's issuer is checked
 * against the policy before any key is fetched; then its signature, `aud` (this issuer), time,
 * single use (`jti`) and every match field by id. Charged to the policy owner (workload_exchange).
 */
export async function workloadToken(request, env) {
  const body = await readJson(request, 32 * 1024);
  assert(body.grant_type === TOKEN_EXCHANGE, 'unsupported_grant_type', `grant_type must be ${TOKEN_EXCHANGE}`);
  assert(JWT_TYPES.includes(body.subject_token_type), 'invalid_request', 'subject_token_type must be urn:ietf:params:oauth:token-type:jwt');
  assert(typeof body.policy === 'string' && POLICY_ID.test(body.policy), 'invalid_request', 'policy must be a trust policy id (wtp_…)');
  assert(typeof body.subject_token === 'string' && body.subject_token.length <= 16384, 'invalid_request', 'subject_token is required');
  const { account } = await rpc(env.REGISTRY, 'global', 'trust-policy-account', { id: body.policy });
  const policy = await rpc(env.ACCOUNTS, account, 'trust-policy-for-exchange', { id: body.policy });
  const adapter = trustAdapter(policy.kind);
  adapter.assertAvailable?.(policy.match, env);
  const audience = adapter.audience?.(policy.match, issuerName(env), env) ?? issuerName(env);
  let header; let unverified;
  try { ({ header, payload: unverified } = decodeJws(body.subject_token, 16384)); } catch { assert(false, 'invalid_grant', 'subject_token is not a JWT'); }
  assert(typeof unverified.iss === 'string' && adapter.issuers(policy.match).includes(unverified.iss), 'invalid_grant', 'The token\'s issuer is not the one this policy trusts');
  const jwks = await issuerJwks(unverified.iss, { fetcher: vendorFetch(env), kid: header.kid });
  let claims;
  try { ({ payload: claims } = await verifyJwt(body.subject_token, jwks, { issuer: unverified.iss, audience, algs: ['RS256', 'ES256'], maxLifetime: HOUR_SECONDS })); }
  catch (error) { assert(false, 'invalid_grant', `The token was refused (${error.message})`); }
  assert(typeof claims.jti === 'string' || typeof claims.uti === 'string' || typeof claims.iat === 'number', 'invalid_grant', 'The token needs a jti, uti or iat to be single-use');
  const reason = adapter.mismatch(claims, policy.match);
  assert(reason === null, 'policy_mismatch', `The token does not match this policy (${reason})`, 403, { field: reason });
  const lifetime = Math.min(policy.token_lifetime_s, Number.isSafeInteger(body.lifetime_seconds) ? Math.max(body.lifetime_seconds, WORKLOAD_LIFETIME.min) : Infinity);
  const { wl, name } = adapter.describe(claims, policy.match);
  // Google's ID tokens may omit jti; Entra access tokens use uti. Different scripts can issue
  // tokens for the same user in the same second: separate their replay keys by the pinned
  // audience. Preserve existing keys for tokens addressed to DBA.
  const fallbackId = `${claims.sub}:${claims.iat}${audience === issuerName(env) ? '' : `:${audience}`}`;
  const replayKey = await sha256b64u(`${claims.iss}\n${claims.jti ?? claims.uti ?? fallbackId}`);
  if (body.requested_token_type === ACCESS_TOKEN_TYPE) return bearerToken(env, account, policy, body, { replayKey, claims, wl });
  assert(body.requested_token_type === undefined, 'invalid_request', `requested_token_type must be ${ACCESS_TOKEN_TYPE} (the bearer form) or absent`);
  await rpc(env.ACCOUNTS, account, 'claim-workload-jti', { key: replayKey, expires_at: claims.exp * 1000, policy: policy.id });
  const issued = await issueCredential(env, account, { public_jwk: body.public_jwk, aud: policy.aud, grants: policy.grants, lifetime_seconds: lifetime, device: { name, kind: 'workload', key_protection: 'software' } }, { source: 'workload', chargeId: `workload-${replayKey}`, op: 'workload_exchange', workload: { [policy.kind]: wl, policy: policy.id } });
  return { access_token: issued.credential, issued_token_type: 'urn:devicebasedauth:params:token-type:credential', token_type: 'DPoP', expires_in: issued.payload.exp - issued.payload.iat, credential: issued.credential, cid: issued.cid, policy: policy.id, cost_microdollars: issued.charged };
}

/**
 * The bearer form (VX5): a `dba-access+jwt` for one of the policy's audiences, at most five
 * minutes, with that audience's grants and the policy's service record as its cid and status
 * entry. Only where the policy allows it, for steps that cannot keep a key (a curl in a workflow).
 */
async function bearerToken(env, account, policy, body, { replayKey, claims, wl }) {
  assert(policy.bearer_allowed && policy.bearer_cid, 'bearer_not_allowed', 'This trust policy does not allow bearer tokens; send public_jwk for a workload credential', 403);
  const audience = body.audience ?? (policy.aud.length === 1 ? policy.aud[0] : undefined);
  assert(typeof audience === 'string' && policy.aud.includes(audience), 'invalid_target', `audience must be one of ${policy.aud.join(', ')}`);
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: audience });
  assert(registered.accept_access_tokens !== false, 'access_tokens_refused', `${audience} does not accept access tokens`, 403);
  const grants = policy.grants.map(g => ({ ...g, actions: g.actions.filter(a => actionNamespace(a) === registered.namespace) })).filter(g => g.actions.length);
  assert(grants.length, 'no_grants', `The policy has no grants for ${audience}`);
  const { record, charged } = await rpc(env.ACCOUNTS, account, 'claim-workload-jti', { key: replayKey, expires_at: claims.exp * 1000, policy: policy.id, bearer: true, price: price('workload_exchange') });
  const iat = Math.floor(Date.now() / 1000);
  const exp = Math.min(iat + BEARER_SECONDS, iat + policy.token_lifetime_s, record.exp);
  const token = { iss: issuerName(env), sub: record.device_id, acct: account, aud: [audience], cid: record.cid, jti: randomId('wlb'), iat, nbf: iat, exp, device: record.device, grants, status: { status_list: { idx: record.status.idx, uri: record.status.uri } }, ver: 1, wl: { [policy.kind]: wl, policy: policy.id } };
  return { access_token: await signAccessToken(token, await activeSigner(env)), issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: exp - iat, audience, policy: policy.id, cost_microdollars: charged };
}

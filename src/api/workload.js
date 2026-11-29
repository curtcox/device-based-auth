import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { trustAdapter, TRUST_ADAPTERS } from '../providers/trust/index.js';
import { issuerJwks } from '../services/oidc-keys.js';
import { issueCredential, validateIssue } from '../services/credentials.js';
import { issuerName } from '../services/issuer.js';
import { decodeJws, sha256b64u } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';

export const WORKLOAD_LIFETIME = Object.freeze({ min: 300, max: 3600, default: 900 });
const POLICY_ID = /^wtp_[0-9A-Z]{16}$/;
const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
const JWT_TYPES = ['urn:ietf:params:oauth:token-type:jwt', 'urn:ietf:params:oauth:token-type:id_token'];

/**
 * Workload trust policies (STATUS B17 VX5): GET lists them (or one); POST creates one (a
 * takeover-sensitive change: recent sign-in, security notice, trust_change price); DELETE removes
 * one. The policy id is also indexed in the registry so the public exchange can find its account.
 */
export async function trustPolicies(route, request, env, auth) {
  const id = route.params.id;
  assert(id === undefined || POLICY_ID.test(id), 'not_found', 'Trust policy not found', 404);
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, auth.account, 'get-trust-policy', { id }) : rpc(env.ACCOUNTS, auth.account, 'list-trust-policies');
  if (request.method === 'DELETE') {
    requireRecentSignIn(auth, 'remove a trust policy');
    const result = await rpc(env.ACCOUNTS, auth.account, 'delete-trust-policy', { id });
    await rpc(env.REGISTRY, 'global', 'trust-policy-unindex', { id, account: auth.account });
    return result;
  }
  requireRecentSignIn(auth, 'add a trust policy');
  const input = await cleanPolicy(env, await readJson(request, 64 * 1024));
  const policyId = randomId('wtp');
  await rpc(env.REGISTRY, 'global', 'trust-policy-index', { id: policyId, account: auth.account });
  try { return await rpc(env.ACCOUNTS, auth.account, 'create-trust-policy', { input, id: policyId, price: price('trust_change') }); }
  catch (error) { await rpc(env.REGISTRY, 'global', 'trust-policy-unindex', { id: policyId, account: auth.account }); throw error; }
}

async function cleanPolicy(env, body) {
  const adapter = trustAdapter(body.kind);
  assert(adapter, 'invalid_policy', `kind must be one of ${Object.keys(TRUST_ADAPTERS).join(', ')}`);
  const name = String(body.name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 100);
  assert(name, 'invalid_policy', 'name is required');
  const lifetime = body.token_lifetime_s ?? WORKLOAD_LIFETIME.default;
  assert(Number.isSafeInteger(lifetime) && lifetime >= WORKLOAD_LIFETIME.min && lifetime <= WORKLOAD_LIFETIME.max, 'invalid_policy', `token_lifetime_s must be ${WORKLOAD_LIFETIME.min}–${WORKLOAD_LIFETIME.max}`);
  // The grants must be issuable as they are, so a policy never fails at exchange time for a reason
  // its owner could have been told now. dba:* actions are not offered to workloads.
  const { aud, grants } = await validateIssue(env, { aud: body.aud, grants: body.grants, lifetime_seconds: lifetime });
  assert(grants.every(g => g.actions.every(a => a !== '*' && !a.startsWith('dba:'))), 'invalid_policy', 'Workloads cannot be granted devicebasedauth.org (dba:) actions');
  return { kind: adapter.kind, name, match: adapter.cleanMatch(body, { grants }), aud, grants, token_lifetime_s: lifetime };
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
  let header; let unverified;
  try { ({ header, payload: unverified } = decodeJws(body.subject_token, 16384)); } catch { assert(false, 'invalid_grant', 'subject_token is not a JWT'); }
  assert(typeof unverified.iss === 'string' && adapter.issuers(policy.match).includes(unverified.iss), 'invalid_grant', 'The token\'s issuer is not the one this policy trusts');
  const jwks = await issuerJwks(unverified.iss, { fetcher: env.PROVIDER_FETCH || fetch, kid: header.kid });
  let claims;
  try { ({ payload: claims } = await verifyJwt(body.subject_token, jwks, { issuer: unverified.iss, audience: issuerName(env), algs: ['RS256', 'ES256'], maxLifetime: 3600 })); }
  catch (error) { assert(false, 'invalid_grant', `The token was refused (${error.message})`); }
  assert(typeof claims.jti === 'string' || typeof claims.iat === 'number', 'invalid_grant', 'The token needs a jti or iat to be single-use');
  const reason = adapter.mismatch(claims, policy.match);
  assert(reason === null, 'policy_mismatch', `The token does not match this policy (${reason})`, 403, { field: reason });
  const lifetime = Math.min(policy.token_lifetime_s, Number.isSafeInteger(body.lifetime_seconds) ? Math.max(body.lifetime_seconds, WORKLOAD_LIFETIME.min) : Infinity);
  const { wl, name } = adapter.describe(claims);
  const replayKey = await sha256b64u(`${claims.iss}\n${claims.jti ?? `${claims.sub}:${claims.iat}`}`);
  await rpc(env.ACCOUNTS, account, 'claim-workload-jti', { key: replayKey, expires_at: claims.exp * 1000, policy: policy.id });
  const issued = await issueCredential(env, account, { public_jwk: body.public_jwk, aud: policy.aud, grants: policy.grants, lifetime_seconds: lifetime, device: { name, kind: 'workload', key_protection: 'software' } }, { source: 'workload', chargeId: `workload-${replayKey}`, op: 'workload_exchange', workload: { [policy.kind]: wl, policy: policy.id } });
  return { access_token: issued.credential, issued_token_type: 'urn:devicebasedauth:params:token-type:credential', token_type: 'DPoP', expires_in: issued.payload.exp - issued.payload.iat, credential: issued.credential, cid: issued.cid, policy: policy.id, cost_microdollars: issued.charged };
}

import { ApiError, assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId, ENROLLMENT_TOKEN_PREFIX } from '../utils/ids.js';
import { signToken, verifyToken, digest } from '../auth/tokens.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { grantsNarrow } from '../../packages/verify/src/grants.js';
import { cleanDevice, issueCredential, validateIssue } from '../services/credentials.js';
import { readEnrollRequest } from './enrollments.js';
import { requireRecentSignIn, hasDbaAction, requireDbaActionsWithinScopes } from '../auth/reverify.js';
import { DAY } from '../utils/time.js';

const MAX_USES = 10000;
const MAX_DAYS = 90;

/**
 * Enrollment tokens (task B2): the owner pre-approves a template once (audiences, grants,
 * lifetime, how many devices, until when) and hands the token to a fleet. Each device still makes
 * its own key and signs its own request; the token replaces only the per-device approval click.
 * The secret is shown once; the account stores only its digest.
 */
export async function enrollmentTokens(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-enrollment-tokens');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'revoke-enrollment-token', { id: route.params.id });
  // A delegating device could otherwise mint a token wider than its own grants: the owner decides.
  if (auth.device && !canAccess({ ...auth, session: false }, SESSION)) {
    throw new ApiError(403, 'forbidden', 'A device cannot make an enrollment token by itself. Ask the owner to approve this one: POST /api/v1/change-requests with kind "enrollment_token_create"',
      { change_request: { url: '/api/v1/change-requests', method: 'POST', kind: 'enrollment_token_create' } });
  }
  const input = await tokenInput(env, auth.account, await readJson(request, 65536));
  if (hasDbaAction(input.grants)) requireRecentSignIn(auth, 'create an enrollment token with permissions on devicebasedauth.org itself (dba:*)');
  requireDbaActionsWithinScopes(auth, input.grants);
  return makeEnrollmentToken(env, auth.account, input, randomId('etk', 12));
}

/**
 * Check an enrollment token's template and limits: { name, aud, grants, lifetime_seconds,
 * max_uses, expires_in_days }, defaults filled in, as they are stored and approved.
 */
export async function tokenInput(env, account, body) {
  const { aud, grants, lifetime } = await validateIssue(env, body, account);
  const maxUses = body.max_uses ?? 1;
  assert(Number.isSafeInteger(maxUses) && maxUses >= 1 && maxUses <= MAX_USES, 'invalid_max_uses', `max_uses must be 1–${MAX_USES}`);
  const days = body.expires_in_days ?? 7;
  assert(Number.isFinite(days) && days > 0 && days <= MAX_DAYS, 'invalid_expiry', `expires_in_days must be more than 0 and at most ${MAX_DAYS}`);
  const name = String(body.name ?? 'Enrollment token').replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 64) || 'Enrollment token';
  return { name, aud, grants, lifetime_seconds: lifetime, max_uses: maxUses, expires_in_days: days };
}

/** Make the token `id` from a checked input. Its secret is in the answer, the only place it ever is. */
export async function makeEnrollmentToken(env, account, { name, aud, grants, lifetime_seconds: lifetime, max_uses, expires_in_days }, id) {
  const expiresAt = Date.now() + Math.round(expires_in_days * DAY);
  // Rounded up so the signed token never lapses before the stored token: the account's
  // "expired" state, not a generic invalid-token error, is what the device sees.
  const secret = await signToken(ENROLLMENT_TOKEN_PREFIX, { account, id, exp: Math.ceil(expiresAt / 1000) }, env.TOKEN_SIGNING_KEY);
  const token = await rpc(env.ACCOUNTS, account, 'create-enrollment-token', { id, name, hash: await digest(secret), template: { aud, grants, lifetime }, max_uses, expires_at: expiresAt });
  return { ...token, token: secret };
}

/**
 * A device redeems a token: POST { request, enrollment_token }. The request is the same
 * dba-enroll+jwt as an ordinary enrollment. Its aud and grants may narrow the template's (never
 * widen them); left out, the template's apply. Charges the issue price to the token's
 * account, like an approval would.
 */
export async function redeemEnrollmentToken(request, env) {
  const body = await readJson(request, 32768);
  const data = await verifyToken(body.enrollment_token, ENROLLMENT_TOKEN_PREFIX, env.TOKEN_SIGNING_KEY);
  assert(data?.account && data.id, 'invalid_enrollment_token', 'Enrollment token is invalid or expired', 401);
  const hash = await digest(body.enrollment_token);
  const { template } = await rpc(env.ACCOUNTS, data.account, 'check-enrollment-token', { id: data.id, hash });
  const { jwk, payload, lifetime, lifetimeRequested, attestation, lineage } = await readEnrollRequest(body.request, { defaults: template, env });
  assert(payload.aud.every(a => template.aud.includes(a)), 'not_narrower', `aud must be within the token's audiences (${template.aud.join(', ')})`, 403);
  assert(grantsNarrow(payload.grants, template.grants), 'not_narrower', "grants must be the token's grants or narrower", 403);
  const issued = await issueCredential(env, data.account, {
    public_jwk: jwk, device: cleanDevice(payload.device), aud: payload.aud, grants: payload.grants,
    lifetime_seconds: lifetimeRequested ? Math.min(lifetime, template.lifetime) : template.lifetime
  }, { source: 'enrollment-token', enrollmentToken: { id: data.id, hash }, attestation, ...(lineage ? { lineage } : {}) });
  return { status: 'approved', credential: issued.credential, cid: issued.cid, device_id: issued.device_id, cost_microdollars: issued.charged };
}

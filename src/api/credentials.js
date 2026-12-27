import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { describeGrant } from '../../packages/verify/src/grants.js';
import { issueCredential, renewCredential } from '../services/credentials.js';
import { exchangeToken } from '../services/access-tokens.js';
import { activeSigner, issuerName } from '../services/issuer.js';
import { signJws } from '../../packages/verify/src/jose.js';
import { CONFIRMATION_TYP } from '../../packages/verify/src/credential.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { requireRecentSignIn, hasDbaAction, reinstatingIssue, requireDbaActionsWithinScopes } from '../auth/reverify.js';
import { parseAppOrigin } from '../../packages/browser-sdk/frame/origins.js';
import { revokeProviderTokensForCids } from './provider-platform.js';
import { checkConfirmNet } from '../auth/dba-net.js';

/** Issue by API (fleets, CI, agents provisioned by a trusted device). */
export async function createCredential(request, env, auth) {
  const body = await readJson(request, 65536);
  // A device signed in to the dashboard (dba:session) acts as its owner; any other device
  // delegates, so it can only issue grants narrower than its own and never past its own expiry.
  const parent = auth.device && !canAccess({ ...auth, session: false }, SESSION) ? auth.device.payload : null;
  // Delegation is one level deep (master plan §12): what a device delegated cannot delegate again.
  if (parent) assert(!auth.device.delegated_by, 'delegation_depth', `This credential was delegated by ${auth.device.delegated_by}; a delegated credential cannot issue credentials itself`, 403);
  // A delegating device is bounded by its own grants; anyone acting as the owner must have signed in recently.
  if (!parent && hasDbaAction(body.grants)) requireRecentSignIn(auth, 'issue a credential with permissions on devicebasedauth.org itself (dba:*)');
  requireDbaActionsWithinScopes(auth, body.grants);
  const key = request.headers.get('Idempotency-Key');
  assert(key === null || /^[\x21-\x7e]{1,128}$/.test(key), 'invalid_idempotency_key', 'Idempotency-Key must be 1–128 printable ASCII characters');
  const issued = await reinstatingIssue(auth, reinstate => issueCredential(env, auth.account, body, {
    source: parent ? 'delegation' : auth.key_id ? 'api' : 'dashboard',
    chargeId: key ? `issue-${auth.account}-${key}` : undefined,
    // A device may only delegate grants narrower than its own, and never past its own expiry.
    parentGrants: parent?.grants, parentAud: parent?.aud, maxExp: parent?.exp, parentCid: parent?.cid, reinstate
  }), { person: !parent });
  return { credential: issued.credential, cid: issued.cid, device_id: issued.device_id, payload: issued.payload, cost_microdollars: issued.charged, balance_microdollars: issued.balance_microdollars, ...(issued.replay ? { idempotent_replay: true } : {}) };
}

export async function listCredentials(request, env, auth) {
  const q = new URL(request.url).searchParams;
  return rpc(env.ACCOUNTS, auth.account, 'list-credentials', { status: q.get('status') || undefined, audience: q.get('audience') || undefined, device_id: q.get('device') || undefined, cursor: q.get('cursor') || undefined });
}

export async function getCredential(route, env, auth) {
  const cred = await rpc(env.ACCOUNTS, auth.account, 'get-credential', { cid: route.params.cid });
  const state = cred.revoked_at ? 'revoked' : cred.exp * 1000 <= Date.now() ? 'expired' : 'active';
  return { ...cred, state, descriptions: cred.grants.map(describeGrant) };
}

export async function credentialDecisions(route, env, auth) {
  await rpc(env.ACCOUNTS, auth.account, 'get-credential', { cid: route.params.cid });
  return rpc(env.ACCOUNTS, auth.account, 'decisions', { cid: route.params.cid });
}

export async function finishRevoke(env, account, result) {
  const { _provider_installs: installs, ...out } = result;
  if (installs?.length && out.revoked?.length) await revokeProviderTokensForCids(env, account, installs, out.revoked);
  return out;
}

async function revokeBody(request) {
  const body = request.method === 'POST' ? await readJson(request) : {};
  return { body, reason: typeof body.reason === 'string' ? body.reason.slice(0, 200) : undefined };
}

/** DELETE /credentials/:cid: revoke one credential. */
export async function revokeCredential(route, request, env, auth) {
  const { reason } = await revokeBody(request);
  return finishRevoke(env, auth.account, await rpc(env.ACCOUNTS, auth.account, 'revoke', { cid: route.params.cid, reason }));
}

/** POST /devices/:id/revoke: revoke every credential of one device. */
export async function revokeDevice(route, request, env, auth) {
  const { reason } = await revokeBody(request);
  return finishRevoke(env, auth.account, await rpc(env.ACCOUNTS, auth.account, 'revoke', { device_id: route.params.id, reason }));
}

/** POST /revoke-app: revoke every credential issued to one app (name and exact origin). */
export async function revokeApp(route, request, env, auth) {
  const { body, reason } = await revokeBody(request);
  assert(typeof body.name === 'string' && body.name.length > 0 && body.name.length <= 100 && parseAppOrigin(body.origin)?.origin === body.origin, 'invalid_app', 'Name an app and its exact origin');
  return finishRevoke(env, auth.account, await rpc(env.ACCOUNTS, auth.account, 'revoke', { app: { name: body.name, origin: body.origin }, reason: reason || 'app revoked by owner' }));
}

/** POST /revoke-all: revoke every credential (optionally one audience's), after an explicit confirm. */
export async function revokeAll(route, request, env, auth) {
  const { body, reason } = await revokeBody(request);
  assert(body.confirm === 'revoke-all', 'confirm_required', 'Send {"confirm":"revoke-all"} to revoke every credential');
  return finishRevoke(env, auth.account, await rpc(env.ACCOUNTS, auth.account, 'revoke', { all: true, audience: body.audience, reason: reason || 'revoke all' }));
}

/** A device revokes its own credential (lost trust in itself, uninstall, logout). */
export async function revokeSelf(env, auth) {
  const result = await rpc(env.ACCOUNTS, auth.account, 'revoke', { cid: auth.device.payload.cid, reason: 'revoked by the device' });
  return finishRevoke(env, auth.account, result);
}

export async function renew(route, request, env, auth) {
  assert(route.params.cid === auth.device.payload.cid, 'forbidden', 'A device can only renew the credential it presents', 403);
  const body = await readJson(request, 16384);
  const result = await renewCredential(env, auth.device, body);
  return { ...result, cost_microdollars: result.charged };
}

export async function token(request, env, auth) {
  return exchangeToken(env, auth.device, await readJson(request));
}

/**
 * POST /api/v1/credentials/:cid/confirm, by the credential's own device (DPoP): open or read its
 * confirmation request; once its gates pass, a dba-confirmation+jwt to send as DBA-Confirmation
 * (spec/credential.md §9). Ask again every retry_after seconds while it waits.
 */
export async function confirmCredential(route, request, env, auth) {
  assert(auth.device?.payload.cid === route.params.cid, 'forbidden', 'A credential is confirmed by its own device (present it with a DPoP proof)', 403);
  const body = request.body === null ? {} : await readJson(request, 4096);
  await checkConfirmNet(env, auth);
  const result = await rpc(env.ACCOUNTS, auth.account, 'confirm-credential', { account: auth.account, cid: route.params.cid, approval_timeout_seconds: body.approval_timeout_seconds });
  if (result.status !== 'confirmed') return result;
  const signer = await activeSigner(env);
  const confirmation = await signJws({ typ: CONFIRMATION_TYP, kid: signer.kid }, { iss: issuerName(env), ...result.claims }, signer.key);
  return { status: 'confirmed', confirmation, expires_at: result.claims.exp, by_timeout: result.claims.by_timeout, cost_microdollars: result.charged };
}

/** POST /api/v1/credentials/:cid/unconfirm: stop trusting a device now (online audiences). */
export async function unconfirmCredential(route, env, auth) {
  return rpc(env.ACCOUNTS, auth.account, 'unconfirm-credential', { cid: route.params.cid });
}

export async function whoami(env, auth) {
  if (!auth.device) return { account: auth.account, kind: auth.kind, scopes: auth.scopes ?? null, ...(auth.sites ? { audiences: auth.sites } : {}) };
  const p = auth.device.payload;
  return { account: auth.account, kind: 'device', device_id: p.sub, cid: p.cid, jti: p.jti, aud: p.aud, exp: p.exp, grants: p.grants, descriptions: p.grants.map(describeGrant) };
}

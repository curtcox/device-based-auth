/**
 * Device sign-in (spec/device-sign-in.md, todo/device_principals.md DP4): a site whose audience says
 * `sign_in_subject: "device"` signs devices in, each as its own user. The device presents the
 * credential it holds for the site, from whichever account issued it, and its grants must allow
 * `<namespace>:sign-in` with all their constraints and gates. The answer is an ordinary OpenID
 * Connect authorization code, exchanged at /oauth/token.
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { signToken } from '../auth/tokens.js';
import { issuerName } from '../services/issuer.js';
import { acceptsGrantor } from '../../packages/verify/src/grantors.js';
import { credentialDeviceKeyId } from '../../packages/verify/src/device-key.js';
import { networkLocation } from '../../packages/verify/src/verifier.js';
import { decideGrants } from './authorize.js';
import { grantedScopes } from './sign-in-claims.js';
import { wantedSignIn } from './oidc-request.js';
import { CODE_SECONDS, SCOPES, redirectAllowed } from './oidc.js';

/** The action a device's grants must allow to sign in to a site with this namespace. */
const signInAction = namespace => `${namespace}:sign-in`;

export const DEVICE_SIGN_IN_ROUTES = [
  { method: 'POST', path: '/api/v1/device-sign-in', access: 'device', handler: 'device-sign-in', summary: 'Sign this device in to a site as itself (spec/device-sign-in.md). Body: the OpenID Connect authorization request the site made (client_id, redirect_uri, response_type: "code", scope, state?, nonce?, code_challenge, code_challenge_method: "S256", acr_values?, and claims?, id_token_hint? or sub? to name the one device that may), for an audience with sign_in_subject "device". Authenticate with a credential for that site (any account may have issued it); its grants must allow <namespace>:sign-in, with their constraints and gates. Returns { redirect }: the site\'s redirect_uri with a code, or with error=access_denied (denied says why); or { pending, gate_request } while a gate waits: ask again after retry_after seconds. The site pays login_device when it exchanges the code.' }
];

export async function deviceSignIn(request, env, auth) {
  const body = await readJson(request);
  const { payload, proof } = auth.device;
  const { audience, sub } = await rpc(env.REGISTRY, 'global', 'device-sign-in', { name: String(body.client_id ?? ''), dk: credentialDeviceKeyId(payload) });
  assert(redirectAllowed(env, audience, body.redirect_uri), 'invalid_redirect_uri', 'redirect_uri is not registered for this client', 400);
  assert(sub, 'account_sign_in', `${audience.name} signs accounts in, not devices: use /oauth/authorize`, 409);
  assert(payload.aud.includes(audience.name), 'wrong_audience', `This credential is not for ${audience.name}`, 403);
  assert(body.response_type === 'code', 'unsupported_response_type', 'response_type must be code');
  assert(body.code_challenge_method === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(body.code_challenge || ''), 'invalid_request', 'PKCE with S256 is required');
  const scopes = String(body.scope || 'openid').split(' ').filter(Boolean);
  assert(scopes.includes('openid') && scopes.every(s => SCOPES.includes(s)), 'invalid_scope', `scope must include openid and only ${SCOPES.join(', ')}`);
  const redirect = new URL(body.redirect_uri);
  redirect.searchParams.set('iss', issuerName(env));
  if (body.state !== undefined) redirect.searchParams.set('state', String(body.state));
  const deny = (code, message, error = 'access_denied') => {
    redirect.searchParams.set('error', error); redirect.searchParams.set('error_description', message);
    return { redirect: redirect.toString(), denied: code };
  };
  const wanted = await wantedSignIn(env, body, { device: true });
  if (wanted.sub && wanted.sub !== sub) return deny('device_mismatch', `${audience.name} asked for another device`, 'login_required');
  if (!acceptsGrantor(audience, payload.acct)) return deny('grantor_not_accepted', `${audience.name} accepts credentials only from accounts its owner chose`);
  const now = Math.floor(Date.now() / 1000); const id = randomId('code', 12);
  const code = {
    id, client_id: audience.name, redirect_uri: body.redirect_uri, code_challenge: body.code_challenge, nonce: body.nonce ? String(body.nonce).slice(0, 256) : undefined, scope: grantedScopes(scopes, null).join(' '),
    subject: sub, auth_time: now, amr: ['dba_device'], dev: payload.sub, cid: payload.cid, device_name: payload.device?.name, ...(payload.home ? { home: payload.home.acct } : {}), expires_at: (now + CODE_SECONDS) * 1000
  };
  // The proof was this request's own, checked and remembered when it authenticated.
  const { decision } = await decideGrants(env, {
    payload, registered: audience, action: signInAction(audience.namespace), location: { network: networkLocation(request) ?? undefined, device: proof?.loc }, caller: payload.acct, now,
    sign_in: { code, acr_values: wanted.acr_values.slice(0, 512) }
  });
  if (decision.gate_request && ['gate_pending', 'step_up_required'].includes(decision.code)) return { pending: true, gate_request: decision.gate_request };
  if (!decision.allow) return deny(decision.code, `This device may not sign in to ${audience.name} (${[...new Set([decision.code, ...(decision.reasons ?? [])])].slice(0, 6).join(', ')})`);
  redirect.searchParams.set('code', await signToken('dbac_', { account: payload.acct, id, exp: now + CODE_SECONDS }, env.TOKEN_SIGNING_KEY));
  return { redirect: redirect.toString() };
}

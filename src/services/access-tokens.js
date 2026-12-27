/** Short-lived access tokens a device gets for its credential, and the confirmation one may need first. */
import { assert } from '../utils/errors.js';
import { checkGrantors } from './grantors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { price } from '../utils/pricing.js';
import { actionNamespace } from '../../packages/verify/src/grants.js';
import { signAccessToken } from '../../packages/verify/src/issuer.js';
import { requestedSubjects } from '../../packages/verify/src/subjects.js';
import { activeSigner } from './issuer.js';
import { MINUTE } from '../utils/time.js';

const ACCESS_TOKEN_SECONDS = 600;

/**
 * Exchange a device credential (already authenticated with its proof) for a short-lived bearer
 * access token for one audience, carrying only the grants in that audience's namespace.
 */
export async function exchangeToken(env, device, { audience }, now = Date.now()) {
  const { payload } = device;
  assert(typeof audience === 'string' && payload.aud.includes(audience), 'invalid_audience', 'audience must be one of the credential\'s audiences');
  const registered = await rpc(env.REGISTRY, 'global', 'get', { name: audience });
  assert(registered.accept_access_tokens !== false, 'access_tokens_refused', `${audience} does not accept access tokens`, 403);
  checkGrantors([registered], payload.acct);
  // A token never outlives the confirmation its credential holds, so it carries no confirmation
  // requirement of its own (it has no device key to bind a confirmation to).
  const confirmedUntil = confirmationUntil(device, now);
  const grants = payload.grants.map(g => {
    const out = { ...g, actions: g.actions.filter(a => actionNamespace(a) === registered.namespace) };
    if (g.require?.confirmation) { const require = withoutConfirmation(g.require); if (require) out.require = require; else delete out.require; }
    return out;
  }).filter(g => g.actions.length);
  assert(grants.length, 'no_grants', `The credential has no grants for ${audience}`);
  const paid = await rpc(env.ACCOUNTS, payload.acct, 'charge', { kind: 'token', amount: price('token'), aggregate: true, now });
  const iat = Math.floor(now / 1000);
  const exp = Math.min(iat + ACCESS_TOKEN_SECONDS, payload.exp, Math.floor(confirmedUntil / 1000));
  // Subject claims follow the grants: only those the audience's grants still ask for.
  const subjectClaims = Object.fromEntries(requestedSubjects(grants).map(p => [`sub_${p}`, payload[`sub_${p}`]]));
  const token = { iss: payload.iss, sub: payload.sub, acct: payload.acct, aud: [audience], cid: payload.cid, jti: randomId('tok'), iat, nbf: iat, exp, ...(payload.dk ? { dk: payload.dk } : {}), ...(payload.home ? { home: payload.home } : {}), device: payload.device, grants, status: payload.status, ver: payload.ver, ...subjectClaims };
  return { access_token: await signAccessToken(token, await activeSigner(env)), token_type: 'Bearer', expires_in: exp - iat, audience, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
}

/** require without its confirmation member (undefined when nothing is left). */
function withoutConfirmation(require) {
  const { confirmation: _c, ...rest } = require;
  return Object.keys(rest).length ? rest : undefined;
}

/**
 * Until when a presenting device's credential is confirmed (ms; Infinity when it needs no
 * confirmation). Throws 403 confirmation_required when it needs one and holds none.
 */
export function confirmationUntil(device, now = Date.now()) {
  if (!device.confirmation?.required) return Infinity;
  assert(device.confirmation.until > now + MINUTE, 'confirmation_required', `This credential needs a current confirmation (POST /api/v1/credentials/${device.payload.cid}/confirm)`, 403);
  return device.confirmation.until;
}

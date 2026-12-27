/**
 * Link a vendor identity that this server's own sign-in service has already proven (task
 * ^link-buttons). A Google or GitHub sign-in goes through Clerk, which keeps the vendor's immutable
 * user id (`provider_user_id`) once the vendor has confirmed it, so linking needs no operator app at
 * Google or GitHub. The id is the same one identity-signin.js reads, so either way links the same identity.
 *
 * Signing in never links by itself: the signed-in owner asks for it here, with a recent sign-in.
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { REVERIFY_MINUTES, requireRecentSignIn } from '../auth/reverify.js';
import { sessionProvider } from '../providers/sign-in/index.js';
import { linkIdentity } from './identities.js';
import { linkableAtVendor } from './identity-signin.js';

const NAMES = Object.freeze({ google: 'Google', github: 'GitHub' });

/**
 * How each vendor account can be linked on this server: `vendor` (POST /identities/link, through
 * DBA's own app there) or `sign_in` (POST /identities/link/sign-in). One that cannot be is left out.
 */
export function identityLinkWays(env) {
  const signIn = sessionProvider(env)?.proves ?? [];
  return Object.fromEntries([...signIn.map(provider => [provider, 'sign_in']), ...linkableAtVendor(env).map(provider => [provider, 'vendor'])]);
}

/** The identities a sign-in proves; the service that keeps them must have answered. */
async function provenBy(via, env, sub) {
  const identities = await via.identities(env, sub);
  assert(identities, 'clerk_unavailable', 'The sign-in service did not answer; try again', 502);
  return identities;
}

/** The one identity at `provider` of the sign-in behind a session token made just now. */
async function fromSession(via, env, provider, token) {
  assert(typeof token === 'string' && token.length <= 8192, 'invalid_request', 'session_token is the session token of the sign-in to link');
  const { sub, factor_age_minutes: age } = await via.session(env, token);
  assert(age !== null && age <= REVERIFY_MINUTES, 'old_sign_in', `That sign-in is more than ${REVERIFY_MINUTES} minutes old. Sign in with it again`, 403);
  const found = (await provenBy(via, env, sub)).filter(i => i.provider === provider);
  assert(found.length === 1, 'wrong_sign_in', `That sign-in ${found.length ? 'has several' : 'is not with a'} ${NAMES[provider]} account${found.length ? 's' : ''}. Sign in with the ${NAMES[provider]} account to link`, 409);
  return found[0];
}

/**
 * The one identity at `provider` that the sign-ins opening this account prove and that is not linked
 * yet. With none or several, only the owner can say which account they mean, by signing in with it.
 */
async function fromAccount(via, env, provider, account) {
  const [{ items: signIns }, { items: linked }] = await Promise.all([rpc(env.ACCOUNTS, account, 'clerk-sign-ins', {}), rpc(env.ACCOUNTS, account, 'list-identities')]);
  const proven = (await Promise.all(signIns.map(({ sub }) => provenBy(via, env, sub)))).flat();
  const fresh = new Map(proven.filter(i => i.provider === provider && !linked.some(l => l.provider === provider && l.subject === i.subject)).map(i => [i.subject, i]));
  assert(fresh.size === 1, 'sign_in_to_link', `Sign in with the ${NAMES[provider]} account to link`, 409);
  return [...fresh.values()][0];
}

/**
 * `POST /api/v1/identities/link/sign-in { provider, session_token? }`: link the Google or GitHub
 * account of a sign-in made just now (`session_token`), or, without one, of a sign-in that already
 * opens this account. The sign-in itself is not added to the account.
 */
export async function linkFromSignIn(request, env, auth) {
  requireRecentSignIn(auth, 'link a vendor account');
  const { provider, session_token: token } = await readJson(request, 16384);
  assert(Object.hasOwn(NAMES, provider ?? ''), 'invalid_provider', `provider must be one of ${Object.keys(NAMES).join(', ')}`);
  const via = sessionProvider(env);
  assert(via?.proves.includes(provider), 'provider_not_configured', `This server has no ${NAMES[provider]} sign-in`, 503);
  return linkIdentity(env, auth.account, token === undefined ? await fromAccount(via, env, provider, auth.account) : await fromSession(via, env, provider, token));
}

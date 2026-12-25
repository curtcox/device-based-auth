import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { verifyClerkSession, clerkAccount } from '../providers/sign-in/clerk.js';
import { clerkUserAccounts, clerkUserEmail, setClerkAccountLink } from '../providers/sign-in/clerk-api.js';

/** POST /api/v1/account: open the account of a sign-in that has none; the route does it (`opens`). */
export const openAccount = auth => ({ account: auth.account, opened: auth.opened === true });

/**
 * GET /api/v1/account/clerk-link: the Google and GitHub sign-ins that open this account, each with
 * what its owner would know it by (read from Clerk now, never stored here).
 */
export async function signInsHere(env, auth) {
  const { items } = await rpc(env.ACCOUNTS, auth.account, 'clerk-sign-ins', {});
  return { items: await Promise.all(items.map(async ({ sub, ...item }) => ({ id: sub, ...item, accounts: env.CLERK_SECRET_KEY ? await clerkUserAccounts(env, sub) : null }))) };
}

/**
 * DELETE /api/v1/account/clerk-link[/:id]: stop a sign-in opening this account (without an id, the
 * only one linked). It needs a recent sign-in and another way in: another sign-in, a dashboard
 * device, recovery codes, a passkey, a verified address.
 */
export async function unlinkSignIn(route, env, auth) {
  requireRecentSignIn(auth, 'unlink a sign-in from your account');
  const { sub, left, email_from } = await rpc(env.ACCOUNTS, auth.account, 'clerk-unlink', { sub: route.params.id });
  await rpc(env.ACCOUNTS, sub, 'clerk-unmark-linked', { from: auth.account });
  await setClerkAccountLink(env, sub, null);
  if (email_from) {
    const email = await clerkUserEmail(env, email_from);
    if (email) await rpc(env.ACCOUNTS, auth.account, 'init', { account: auth.account, email, existing: true, ...(email_from !== auth.account ? { link_sub: email_from } : {}) });
  }
  return { linked: left > 0, unlinked: sub };
}

/**
 * POST /api/v1/account/clerk-link { session_token }: let the Clerk user who holds that session sign
 * in to this account too (done/clerk_free_accounts.md §3.6, task B9). Refused when that user already
 * opens another account, or has its own account with money or credentials. It needs a recent
 * sign-in: a sign-in is a way into the account.
 */
export async function linkSignIn(request, env, auth) {
  requireRecentSignIn(auth, 'link a sign-in to your account');
  assert(env.CLERK_SECRET_KEY, 'clerk_unavailable', 'This server has no Google or GitHub sign-in', 503);
  const body = await readJson(request, 16384);
  assert(typeof body.session_token === 'string' && body.session_token.length <= 8192, 'invalid_request', 'session_token is the Clerk session token of the sign-in to link');
  const claims = await verifyClerkSession(env, body.session_token);
  assert(clerkAccount(claims) === claims.sub || clerkAccount(claims) === auth.account, 'clerk_user_linked', 'That sign-in already opens another account', 409);
  assert(claims.sub !== auth.account, 'already_linked', 'That sign-in is this account\'s own', 409);
  const { has_history: used } = await rpc(env.ACCOUNTS, claims.sub, 'clerk-history', { for_account: auth.account });
  assert(!used, 'clerk_user_has_account', 'That sign-in already has its own devicebasedauth.org account with a balance or credentials; use another sign-in', 409);
  // The account first: if Clerk's update then fails, nothing opens it yet and linking again works.
  await rpc(env.ACCOUNTS, auth.account, 'clerk-link', { sub: claims.sub });
  await rpc(env.ACCOUNTS, claims.sub, 'clerk-mark-linked', { account: claims.sub, linked_to: auth.account });
  await setClerkAccountLink(env, claims.sub, auth.account);
  return { linked: true };
}

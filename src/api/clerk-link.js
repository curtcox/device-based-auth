import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { clientAddress } from '../auth/middleware.js';
import { factorAgeMinutes, requireRecentSignIn, REVERIFY_MINUTES } from '../auth/reverify.js';
import { verifyClerkSession, clerkAccount } from '../providers/sign-in/clerk.js';
import { clerkUserAccounts, clerkUserEmail, setClerkAccountLink } from '../providers/sign-in/clerk-api.js';

/** POST /api/v1/account: open the account of a sign-in that has none; the route does it (`opens`). */
export const openAccount = auth => ({ account: auth.account, opened: auth.opened === true });

/**
 * GET /api/v1/account/clerk-link: the Google and GitHub sign-ins that open this account, each with
 * what its owner would know it by (read from Clerk now, never stored here).
 */
export async function signInsHere(env, auth) {
  const { items, moved_to } = await rpc(env.ACCOUNTS, auth.account, 'clerk-sign-ins', {});
  return { ...(moved_to ? { moved_to } : {}), items: await Promise.all(items.map(async ({ sub, ...item }) => ({ id: sub, ...item, accounts: env.CLERK_SECRET_KEY ? await clerkUserAccounts(env, sub) : null }))) };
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
 * May the sign-in behind `claims` leave the account it opens now (`own`, op_clerk_own_account)? It
 * must itself be recent and past that account's own dashboard checks, as opening that account would
 * need, and that account must keep another way in. Until `leave` says the person has seen what stays
 * there, the refusal tells them (`other_account`).
 */
function requireLeaving(own, claims, leave) {
  const age = factorAgeMinutes(claims);
  assert(age !== null && age <= REVERIFY_MINUTES, 'old_sign_in', `That sign-in opens an account of its own, and is more than ${REVERIFY_MINUTES} minutes old. Sign in with it again`, 403);
  assert(!own.held, 'other_account_gated', 'That sign-in opens an account of its own, whose dashboard asks for more than the sign-in: approve this sign-in there first', 403, { account: claims.sub });
  const told = { other_account: own.leaves };
  assert(own.empty || Object.values(own.leaves.ways_in).some(Boolean), 'other_account_needs_way_in', 'That sign-in is the only way into an account of its own, which holds something: give that account another way in first', 409, told);
  assert(leave === true, 'clerk_user_has_account', 'That sign-in already opens an account of its own. It can open this one instead (leave: true); what is in the other account stays there', 409, told);
}

/**
 * POST /api/v1/account/clerk-link { session_token, leave? }: let the Clerk user who holds that
 * session sign in to this account too (done/clerk_free_accounts.md §3.6, task B9). Refused when that
 * user already opens another account that is not its own. One with an account of its own that was used
 * leaves it only with `leave` (^md-link-used-signin): nothing in it moves. It needs a recent sign-in:
 * a sign-in is a way into the account.
 */
export async function linkSignIn(request, env, auth) {
  requireRecentSignIn(auth, 'link a sign-in to your account');
  assert(env.CLERK_SECRET_KEY, 'clerk_unavailable', 'This server has no Google or GitHub sign-in', 503);
  const { session_token: token, leave = false } = await readJson(request, 16384);
  assert(typeof token === 'string' && token.length <= 8192, 'invalid_request', 'session_token is the Clerk session token of the sign-in to link');
  assert(typeof leave === 'boolean', 'invalid_request', 'leave is true or false');
  const claims = await verifyClerkSession(env, token);
  const { sub } = claims;
  assert([sub, auth.account].includes(clerkAccount(claims)), 'clerk_user_linked', 'That sign-in already opens another account', 409);
  assert(sub !== auth.account, 'already_linked', 'That sign-in is this account\'s own', 409);
  const own = await rpc(env.ACCOUNTS, sub, 'clerk-own-account', { account: sub, for_account: auth.account, session: `sid:${claims.sid}`, addr: clientAddress(request) });
  assert(own.state !== 'linked', 'clerk_user_linked', 'That sign-in already opens another account', 409);
  const leaving = own.state === 'used';
  if (leaving) requireLeaving(own, claims, leave);
  // The account first: if a later step fails, nothing opens it yet and linking again works.
  await rpc(env.ACCOUNTS, auth.account, 'clerk-link', { sub });
  await rpc(env.ACCOUNTS, sub, 'clerk-mark-linked', { account: sub, linked_to: auth.account, ...(leaving ? { leaving, empty: own.empty } : {}) });
  await setClerkAccountLink(env, sub, auth.account);
  return { linked: true, ...(leaving ? { left: own.leaves.account } : {}) };
}

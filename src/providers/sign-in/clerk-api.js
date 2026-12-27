import { assert } from '../../utils/errors.js';

/** The primary address of a Clerk user (its API's or webhook's JSON), when Clerk verified it; else null. */
export function verifiedAddress(user) {
  const primary = (user.email_addresses || []).find(e => e.id === user.primary_email_address_id);
  return primary?.verification?.status === 'verified' ? primary.email_address : null;
}

/** A Clerk user, or undefined when Clerk did not answer. */
async function clerkUser(env, userId) {
  const doFetch = typeof env.CLERK_FETCH === 'function' ? env.CLERK_FETCH : fetch;
  try {
    const response = await doFetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` }, signal: AbortSignal.timeout(3000) });
    return response.ok ? await response.json() : undefined;
  } catch { return undefined; }
}

/** A user's verified primary address (null: none), or undefined when Clerk did not answer. */
export async function clerkUserEmail(env, userId) {
  const user = await clerkUser(env, userId);
  return user && verifiedAddress(user);
}

/** What a user signs in with, to tell one sign-in from another: [{ provider: 'google' | 'github', name }]; null when Clerk did not answer. */
export async function clerkUserAccounts(env, userId) {
  const user = await clerkUser(env, userId);
  return user ? (user.external_accounts ?? []).map(a => ({ provider: String(a.provider).replace('oauth_', ''), name: (a.provider === 'oauth_github' && a.username) || a.email_address || null })) : null;
}

const PROVEN = Object.freeze({ oauth_google: 'google', oauth_github: 'github' });

/**
 * The vendor accounts a user has proven to Clerk, as identities to link: the vendor's immutable
 * user id, never its address, is what counts. An address is shown only when Clerk verified it, as
 * a vendor may pass on one it has not. Null when Clerk did not answer.
 */
export async function clerkUserIdentities(env, userId) {
  const user = await clerkUser(env, userId);
  if (!user) return null;
  const verified = (user.email_addresses ?? []).filter(e => e.verification?.status === 'verified').map(e => e.email_address?.toLowerCase());
  return (user.external_accounts ?? []).filter(a => Object.hasOwn(PROVEN, a.provider) && a.provider_user_id && a.verification?.status === 'verified').map(a => {
    const github = a.provider === 'oauth_github';
    const display = github ? { login: a.username } : { email: verified.includes(a.email_address?.toLowerCase()) ? a.email_address : null };
    return { provider: PROVEN[a.provider], subject: String(a.provider_user_id), display: Object.fromEntries(Object.entries(display).filter(([, shown]) => shown)) };
  });
}

/**
 * Name (or with null, forget) the devicebasedauth.org account a Clerk user signs in to, in the
 * user's public metadata (done/clerk_free_accounts.md §3.6, task B9). Clerk puts it in the
 * session token as `dba_account` once the session token is customized (docs/ops/deployment.md §3).
 * Only this backend can write public metadata. env.CLERK_FETCH replaces fetch in tests only.
 */
export async function setClerkAccountLink(env, userId, account) {
  assert(env.CLERK_SECRET_KEY, 'clerk_unavailable', 'This server has no Google or GitHub sign-in', 503);
  const doFetch = typeof env.CLERK_FETCH === 'function' ? env.CLERK_FETCH : fetch;
  let response;
  try {
    response = await doFetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}/metadata`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ public_metadata: { dba_account: account } }), signal: AbortSignal.timeout(10000)
    });
  } catch { response = null; }
  assert(response?.ok, 'clerk_unavailable', 'The sign-in service did not take the change; try again', 502);
}

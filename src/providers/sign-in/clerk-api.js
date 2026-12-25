import { assert } from '../../utils/errors.js';

/** The primary address of a Clerk user (its API's or webhook's JSON), when Clerk verified it; else null. */
export function verifiedAddress(user) {
  const primary = (user.email_addresses || []).find(e => e.id === user.primary_email_address_id);
  return primary?.verification?.status === 'verified' ? primary.email_address : null;
}

/** A user's verified primary address (null: none), or undefined when Clerk did not answer. */
export async function clerkUserEmail(env, userId) {
  const doFetch = typeof env.CLERK_FETCH === 'function' ? env.CLERK_FETCH : fetch;
  try {
    const response = await doFetch(`https://api.clerk.com/v1/users/${encodeURIComponent(userId)}`, { headers: { Authorization: `Bearer ${env.CLERK_SECRET_KEY}` }, signal: AbortSignal.timeout(3000) });
    return response.ok ? verifiedAddress(await response.json()) : undefined;
  } catch { return undefined; }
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

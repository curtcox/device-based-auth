import { verifyToken as verifyClerkToken } from '@clerk/backend';
import { assert } from '../../utils/errors.js';
import { factorAgeMinutes } from '../../auth/reverify.js';
import { clerkWebhook } from './clerk-webhook.js';
import { clerkUserEmail, clerkUserIdentities, setClerkAccountLink } from './clerk-api.js';

/** Verify a Clerk session token; its claims, or a 401. */
export async function verifyClerkSession(env, token) {
  assert(env.CLERK_SECRET_KEY, 'invalid_auth', 'Session sign-in is not configured', 401);
  let claims;
  // env.CLERK_VERIFY_TOKEN replaces Clerk's verifier in tests only.
  const verify = env.CLERK_VERIFY_TOKEN || verifyClerkToken;
  try { claims = await verify(token, { secretKey: env.CLERK_SECRET_KEY, authorizedParties: [env.APP_ORIGIN] }); } catch { claims = null; }
  assert(claims?.sub && claims.sid, 'invalid_auth', 'Invalid session', 401);
  return claims;
}

/** The account a Clerk user signs in to: the linked one (`dba_account`), or their own. */
export const clerkAccount = claims => typeof claims.dba_account === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(claims.dba_account) ? claims.dba_account : claims.sub;

/**
 * Clerk as a sign-in provider (src/providers/sign-in/index.js). Optional: without its keys the
 * dashboard signs in with devices only, accounts are made by paying with a device (task B9), and
 * its routes answer as unconfigured (PRINCIPLES.md §9.2).
 */
export const CLERK = Object.freeze({
  id: 'clerk',
  name: 'Clerk',
  // Verifying sessions needs only the secret key; the publishable key is for the browser.
  configured: env => Boolean(env.CLERK_SECRET_KEY),
  /** A session bearer token: who signed in, the account it opens and how recently. */
  async session(env, token) {
    const claims = await verifyClerkSession(env, token);
    return { sub: claims.sub, sid: claims.sid, account: clerkAccount(claims), factor_age_minutes: factorAgeMinutes(claims) };
  },
  /** The address it verified for a user (null: none), or undefined when it did not answer. */
  email: clerkUserEmail,
  /** Vendors whose accounts its sign-ins prove, and those a user has proven (null: it did not answer). */
  proves: Object.freeze(['google', 'github']),
  identities: clerkUserIdentities,
  webhook: clerkWebhook,
  setAccountLink: setClerkAccountLink,
});

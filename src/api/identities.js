import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { linkIdentity, unlinkIdentity } from '../services/identities.js';
import { recordMembership } from '../services/rosters.js';

const IDENTITY_ID = /^idl_[0-9A-Z]{16}$/;

/**
 * GET /api/v1/identities lists the account's linked vendor identities (identity:read, so a
 * sibling site with `dba:identity:read` can show "GitHub: alice" and match owners by id);
 * DELETE /api/v1/identities/:id unlinks one (identity:write, recent sign-in, security notice).
 * Linking happens only through a vendor's own sign-in (STATUS B17 VX7).
 */
export async function identities(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-identities');
  const id = route.params.id;
  assert(IDENTITY_ID.test(id ?? ''), 'not_found', 'Linked identity not found', 404);
  requireRecentSignIn(auth, 'unlink a vendor account');
  return unlinkIdentity(env, auth.account, id);
}

/**
 * POST /api/v1/dev/identities (local only): link an identity as if its vendor had proven it, for
 * tests and samples (production links through `POST /api/v1/identities/link`, identity-signin.js).
 */
export async function devLinkIdentity(request, env, auth) {
  assert(env.ENVIRONMENT === 'local', 'not_found', 'Not found', 404);
  return linkIdentity(env, auth.account, await readJson(request, 4096));
}

/**
 * POST /api/v1/dev/roster (local only): record a membership fact in a roster as a vendor adapter would
 * ({ identity: { provider, instance?, subject }, provider, org, group?, role?, member, ttl_s? }).
 */
export async function devMembership(request, env) {
  assert(env.ENVIRONMENT === 'local', 'not_found', 'Not found', 404);
  const { identity, ...record } = await readJson(request, 4096);
  return recordMembership(env, identity, { source: 'dev', ...record });
}

import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { cleanAssertionIssuer } from '../auth/id-jag.js';

const ISSUER_ID = /^asi_[0-9A-Z]{16}$/;

/**
 * Enterprise Managed Auth issuers (STATUS B17 VX6, AN10): GET lists them (identity:read); POST
 * { issuer } trusts one (identity:write, recent sign-in, trust_change); DELETE …/:id stops.
 * Each issuer is trusted by at most one account (409 issuer_registered_elsewhere).
 */
export async function assertionIssuers(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-assertion-issuers');
  if (request.method === 'DELETE') {
    assert(ISSUER_ID.test(route.params.id ?? ''), 'not_found', 'Assertion issuer not found', 404);
    requireRecentSignIn(auth, 'stop trusting a sign-in issuer');
    const { issuer, ...result } = await rpc(env.ACCOUNTS, auth.account, 'delete-assertion-issuer', { id: route.params.id });
    await rpc(env.REGISTRY, 'global', 'assertion-issuer-release', { issuer, account: auth.account });
    return result;
  }
  requireRecentSignIn(auth, 'trust a sign-in issuer');
  const { issuer, kind } = cleanAssertionIssuer((await readJson(request, 4096)).issuer);
  const claim = await rpc(env.REGISTRY, 'global', 'assertion-issuer-claim', { issuer, account: auth.account });
  try { return await rpc(env.ACCOUNTS, auth.account, 'add-assertion-issuer', { issuer, kind, price: price('trust_change') }); }
  catch (error) {
    if (claim.created) await rpc(env.REGISTRY, 'global', 'assertion-issuer-release', { issuer, account: auth.account });
    throw error;
  }
}

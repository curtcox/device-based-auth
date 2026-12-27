import { ApiError, assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { cleanAssertionIssuer } from '../auth/id-jag.js';

const ISSUER_ID = /^asi_[0-9A-Z]{16}$/;

/**
 * Enterprise Managed Auth issuers (task B17 VX6, AN10): GET lists them (identity:read); POST
 * { issuer } trusts one (identity:write, recent sign-in, trust_change); DELETE …/:id stops.
 * Each issuer is trusted by at most one account (409 issuer_registered_elsewhere).
 */
export async function assertionIssuers(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-assertion-issuers');
  if (request.method === 'DELETE') {
    assert(ISSUER_ID.test(route.params.id ?? ''), 'not_found', 'Assertion issuer not found', 404);
    requireRecentSignIn(auth, 'stop trusting a sign-in issuer');
    const { issuer, ...result } = await rpc(env.ACCOUNTS, auth.account, 'delete-assertion-issuer', { id: route.params.id });
    await rpc(env.REGISTRY, 'global', 'assertion-issuer-release', { issuers: [issuer], account: auth.account });
    return result;
  }
  requireRecentSignIn(auth, 'trust a sign-in issuer');
  return trustIssuer(env, auth.account, cleanAssertionIssuer((await readJson(request, 4096)).issuer));
}

/**
 * PUT /api/v1/ema/issuer { ema_issuer } (Enterprise Managed Auth express setup, AN10): Claude,
 * holding ema_issuer:manage from a consent its admin gave on DBA's own page (which needed a recent
 * sign-in), registers the organization's Claude issuer. Only Claude issuers; a customer IdP is
 * added in the dashboard. It becomes the only trusted issuer, as Claude's documentation asks and
 * the consent page says. Idempotent: the same issuer again is answered without a charge. Refusals
 * are in the form Claude shows to the admin: { error: <code>, error_description }.
 */
export async function emaSetup(request, env, auth) {
  try {
    const cleaned = cleanAssertionIssuer((await readJson(request, 4096)).ema_issuer);
    assert(cleaned.kind === 'claude', 'invalid_issuer', 'ema_issuer must be a Claude issuer (https://identity.anthropic.com/issuers/…); add other issuers in the dashboard', 400);
    return await trustIssuer(env, auth.account, cleaned, true);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status >= 500) throw error;
    throw new ApiError(error.status, error.code, error.message, { ...error.details, error: SETUP_ERRORS[error.code] ?? error.code, error_description: error.message });
  }
}
/** Our codes that Claude's documentation has a name for. */
const SETUP_ERRORS = { issuer_registered_elsewhere: 'issuer_in_use' };

async function trustIssuer(env, account, { issuer, kind }, only = false) {
  const claim = await rpc(env.REGISTRY, 'global', 'assertion-issuer-claim', { issuer, account });
  try {
    const { replaced, ...trusted } = await rpc(env.ACCOUNTS, account, 'add-assertion-issuer', { issuer, kind, only, price: price('trust_change') });
    if (replaced.length) await rpc(env.REGISTRY, 'global', 'assertion-issuer-release', { issuers: replaced, account });
    return { ...trusted, ...(only ? { replaced } : {}) };
  } catch (error) {
    if (claim.created) await rpc(env.REGISTRY, 'global', 'assertion-issuer-release', { issuers: [issuer], account });
    throw error;
  }
}

/**
 * `grant_type=urn:ietf:params:oauth:grant-type:token-exchange` at `/oauth/token` (task B17
 * VX6, src/auth/assertions.js): a vendor token for an existing linked identity, from a client
 * that identity's account already connected, becomes a 15-minute connector token for one site.
 * `grant_type=…:jwt-bearer` does the same for an ID-JAG from a registered EMA issuer (id-jag.js).
 */
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { digest } from '../auth/tokens.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { ACCESS_TOKEN_TYPE, ASSERTION_TOKEN_SECONDS, SUBJECT_TOKEN_TYPES, verifyAssertion } from '../auth/assertions.js';
import { identityAccount } from '../services/identities.js';
import { connectorSite, connectorToken, connectorScope } from '../services/connectors.js';
import { requireSettledPrices } from './vendor-routes.js';
import { assertionIssuer, verifyIdJag } from '../auth/id-jag.js';
import { issuerName } from '../services/issuer.js';
import { sha256b64u } from '../../packages/verify/src/jose.js';

/**
 * Returns the token response body, or { error, error_description, status } for the caller to
 * send as an OAuth error.
 */
export async function exchangeAssertion(env, params) {
  try { requireSettledPrices({ d37: true }, env); }
  catch { return { error: 'temporarily_unavailable', error_description: 'This exchange is built but its price (D37) is not settled yet', status: 503 }; }
  if (!SUBJECT_TOKEN_TYPES.includes(params.subject_token_type)) return { error: 'invalid_request', error_description: 'subject_token_type must be an access_token, id_token or jwt token type' };
  if (params.requested_token_type !== undefined && params.requested_token_type !== ACCESS_TOKEN_TYPE) return { error: 'invalid_request', error_description: 'Only access tokens are issued' };
  const site = typeof params.resource === 'string' ? connectorSite(params.resource, env) : null;
  if (!site) return { error: 'invalid_target', error_description: 'resource must be the MCP URL of a site devicebasedauth.org connects' };
  if (typeof params.client_id !== 'string' || !params.client_id) return { error: 'invalid_client', error_description: 'client_id is required', status: 401 };
  let account; let result;
  try {
    const { identity } = await verifyAssertion(env, params.subject_token, { fetcher: vendorFetch(env) });
    account = await identityAccount(env, identity);
    if (!account) return { error: 'invalid_grant', error_description: 'No devicebasedauth.org account has linked this identity' };
    result = await rpc(env.ACCOUNTS, account, 'connector-assert', { client: await digest(params.client_id), site: site.name, price: price('identity_exchange') });
  } catch (error) {
    if (error instanceof ApiError && error.status === 402) return { error: 'temporarily_unavailable', error_description: 'The account\'s devicebasedauth.org balance is empty', status: 503 };
    if (error instanceof ApiError && error.status < 500) return { error: 'invalid_grant', error_description: error.message };
    throw error;
  }
  const token = await connectorToken(env, account, result.record, site.name, Date.now(), ASSERTION_TOKEN_SECONDS);
  return { access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: ASSERTION_TOKEN_SECONDS, scope: connectorScope(result.record, site.name), cost_microdollars: result.charged };
}

/** grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer with an ID-JAG (AN10). Same answers. */
export async function exchangeIdJag(env, params) {
  try { requireSettledPrices({ d37: true }, env); }
  catch { return { error: 'temporarily_unavailable', error_description: 'This exchange is built but its price (D37) is not settled yet', status: 503 }; }
  if (typeof params.client_id !== 'string' || !params.client_id) return { error: 'invalid_client', error_description: 'client_id is required', status: 401 };
  let account; let result; let site;
  try {
    const { issuer, kid } = assertionIssuer(params.assertion);
    // The issuer must be one an account registered, before any of its keys are fetched.
    ({ account } = await rpc(env.REGISTRY, 'global', 'assertion-issuer-account', { issuer }));
    if (!account) return { error: 'invalid_grant', error_description: 'No devicebasedauth.org account trusts this issuer' };
    const claims = await verifyIdJag(params.assertion, { issuer, kid, audience: issuerName(env), clientId: params.client_id, fetcher: vendorFetch(env) });
    const resource = params.resource ?? claims.resource;
    if (params.resource !== undefined && claims.resource !== undefined && claims.resource !== params.resource) return { error: 'invalid_target', error_description: 'resource differs from the assertion\'s' };
    site = typeof resource === 'string' ? connectorSite(resource, env) : null;
    if (!site) return { error: 'invalid_target', error_description: 'resource must be the MCP URL of a site devicebasedauth.org connects' };
    result = await rpc(env.ACCOUNTS, account, 'jag-exchange', { issuer, email: claims.email, jti_key: await sha256b64u(`${issuer}\n${claims.jti}`), expires_at: claims.exp * 1000, client: await digest(params.client_id), site: site.name, price: price('identity_exchange') });
  } catch (error) {
    if (error instanceof ApiError && error.status === 402) return { error: 'temporarily_unavailable', error_description: 'The account\'s devicebasedauth.org balance is empty', status: 503 };
    if (error instanceof ApiError && error.status < 500) return { error: 'invalid_grant', error_description: error.message };
    throw error;
  }
  const token = await connectorToken(env, account, result.record, site.name, Date.now(), ASSERTION_TOKEN_SECONDS);
  return { access_token: token, issued_token_type: ACCESS_TOKEN_TYPE, token_type: 'Bearer', expires_in: ASSERTION_TOKEN_SECONDS, scope: connectorScope(result.record, site.name), cost_microdollars: result.charged };
}

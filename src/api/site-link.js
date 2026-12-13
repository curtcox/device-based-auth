import { assert } from '../utils/errors.js';
import { connectorSite } from '../services/connectors.js';
import { siteDiscovery } from '../services/site-discovery.js';
import { boundedJson, requireServiceOptIn } from '../services/joined.js';
import { joinedEndpoint } from '../services/joined-local-origins.js';
import { activeSigner, issuerName } from '../services/issuer.js';
import { signJws } from '../../packages/verify/src/jose.js';
import { randomId } from '../utils/ids.js';

/** The JWT type a site's link_status_url accepts (subetha workers/api/src/dba.ts dbaLinkStatus). */
export const LINK_CHECK_TYP = 'dba-link-check+jwt';
const LINK_CHECK_SECONDS = 60;

/** A one-minute question for one site: is this DBA account linked to an account there? */
export async function linkCheckToken(env, account, audience, now = Date.now()) {
  const signer = await activeSigner(env);
  const iat = Math.floor(now / 1000);
  return signJws({ typ: LINK_CHECK_TYP, kid: signer.kid }, { iss: issuerName(env), aud: [audience], acct: account, svc: 'link-check', jti: randomId('lnk'), iat, exp: iat + LINK_CHECK_SECONDS }, signer.key);
}

/**
 * GET /api/v1/oauth/site-link?resource=… (dashboard session): is the signed-in account linked at
 * the first-party site an AI client is being approved for (task B17 VX6)? The consent page asks
 * so it can offer to create or link an account there before the client is refused with
 * account_not_linked. `linked` is true or false when the site answered, and null when it can't
 * say (no link_status_url, no link-check opt-in, unreachable, slow, or a malformed answer): the
 * page then says nothing. link_url and signin_url are operator-controlled, never the site's.
 */
export async function siteLink(request, env, auth) {
  const resource = new URL(request.url).searchParams.get('resource');
  const site = resource ? connectorSite(resource, env) : null;
  assert(site, 'invalid_resource', 'resource must be a first-party site\'s MCP server', 400);
  const meta = siteDiscovery(site, env);
  const answer = linked => ({ site: site.name, linked, link_url: joinedEndpoint(env, site, meta.link_url), signin_url: meta.signin_url ? joinedEndpoint(env, site, meta.signin_url) : null });
  const fetcher = env.JOINED_FETCH || (env.ENVIRONMENT === 'local' && env.JOINED_STUBS === 'true' ? null : fetch);
  if (!meta.link_status_url || !fetcher) return answer(null);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await requireServiceOptIn(env, site, controller.signal, { service: 'link-check' });
    const token = await linkCheckToken(env, auth.account, site.name);
    const response = await fetcher(joinedEndpoint(env, site, meta.link_status_url), { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: controller.signal });
    if (!response.ok) { await response.body?.cancel(); return answer(null); }
    const body = await boundedJson(response, 1024);
    return answer(body?.site === site.name && typeof body.linked === 'boolean' ? body.linked : null);
  } catch {
    return answer(null);
  } finally { clearTimeout(timer); }
}

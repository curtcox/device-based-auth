import { FIRST_PARTY, LEDGER_AUDIENCE } from './first-party.js';
import { issuerName } from './issuer.js';

/** Where `setup-dba` and the other Actions live (todo/github_integration.md §7.4). */
export const ACTIONS_REPO = 'curtcox/dba-actions';

/**
 * How DBA meets GitHub (STATUS B12 GH9, todo/github_integration.md §13): the App to install (null
 * until the operator registers it, D23), the `audience` a workflow requests for its Actions OIDC
 * token (DBA's issuer) and the Actions repository.
 */
function githubDiscovery(env = {}) {
  const slug = env.GITHUB_APP_SLUG || null;
  return {
    app_slug: slug,
    install_url: slug ? `https://github.com/apps/${encodeURIComponent(slug)}/installations/new` : null,
    oidc_audience: issuerName(env),
    actions_repo: ACTIONS_REPO
  };
}

/** Discovery metadata describes advertised interfaces, not their live availability. */
/** One site's discovery metadata; `env` fills DBA's `github` member. */
export function siteDiscovery(site, env) {
  const origin = `https://${site.name}`;
  const dba = site.namespace === 'dba';
  if (site.namespace === 'tally') return {
    name: site.name, namespace: site.namespace, origin, summary_url: site.summary_url,
    service_tokens: ['joined-view'], openapi_url: null, llms_url: null, mcp_url: null,
    link_url: `${origin}/`, deposit_url: `${origin}/`, link_status_url: null,
    signin_url: null, events_jwks_url: null
  };
  return {
    service_tokens: dba ? [] : site.namespace === 'subetha' ? ['joined-view', 'link-check'] : ['joined-view'],
    name: site.name, namespace: site.namespace, origin,
    openapi_url: `${origin}/openapi.json`,
    llms_url: `${origin}/llms.txt`,
    mcp_url: `${origin}/mcp`,
    summary_url: site.summary_url,
    link_url: site.namespace === 'hashbin' ? `${origin}/account#dba` : site.namespace === 'cronly' ? `${origin}/app.html#account` : dba ? `${origin}/app.html#sites` : site.namespace === 'subetha' ? `${origin}/console/#tab=devices` : `${origin}/app.html#devices`,
    // subetha answers link checks (GET /v1/dba/link-status) and signs people up from DBA: the
    // connector consent page uses both before an AI client is approved (STATUS B17 VX6).
    link_status_url: site.namespace === 'subetha' ? `${origin}/v1/dba/link-status` : null,
    signin_url: site.namespace === 'subetha' ? `${origin}/console/#signin=dba` : null,
    deposit_url: site.namespace === 'hashbin' ? `${origin}/deposit.html` : site.namespace === 'cronly' ? `${origin}/app.html#account` : site.namespace === 'subetha' ? `${origin}/console/#tab=billing` : `${origin}/app.html#billing`,
    events_jwks_url: dba ? `${origin}/.well-known/jwks.json` : null,
    ...(dba ? { github: githubDiscovery(env) } : {})
  };
}

/** All first-party sites, with absent interfaces represented explicitly by null. */
export function sitesDiscovery(env) { return { dba_sites: 1, sites: [...FIRST_PARTY, LEDGER_AUDIENCE].map(site => siteDiscovery(site, env)) }; }

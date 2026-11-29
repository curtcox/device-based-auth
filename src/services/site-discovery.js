import { FIRST_PARTY } from './first-party.js';

/** Discovery metadata describes advertised interfaces, not their live availability. */
export function siteDiscovery(site) {
  const origin = `https://${site.name}`;
  const dba = site.namespace === 'dba';
  return {
    service_tokens: dba ? [] : ['joined-view'],
    name: site.name, namespace: site.namespace, origin,
    openapi_url: `${origin}/openapi.json`,
    llms_url: `${origin}/llms.txt`,
    mcp_url: `${origin}/mcp`,
    summary_url: site.summary_url,
    link_url: site.namespace === 'hashbin' ? `${origin}/account#dba` : site.namespace === 'cronly' ? `${origin}/app.html#account` : dba ? `${origin}/app.html#sites` : site.namespace === 'subetha' ? `${origin}/console/#tab=devices` : `${origin}/app.html#devices`,
    deposit_url: site.namespace === 'hashbin' ? `${origin}/deposit.html` : site.namespace === 'cronly' ? `${origin}/app.html#account` : site.namespace === 'subetha' ? `${origin}/console/#tab=billing` : `${origin}/app.html#billing`,
    events_jwks_url: dba ? `${origin}/.well-known/jwks.json` : null
  };
}

/** All first-party sites, with absent interfaces represented explicitly by null. */
export function sitesDiscovery() { return { dba_sites: 1, sites: FIRST_PARTY.map(siteDiscovery) }; }

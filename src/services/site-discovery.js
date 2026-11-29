import { FIRST_PARTY } from './first-party.js';

/** Discovery metadata describes advertised interfaces, not their live availability. */
export function siteDiscovery(site) {
  const origin = `https://${site.name}`;
  const dba = site.namespace === 'dba';
  return {
    name: site.name, namespace: site.namespace, origin,
    openapi_url: site.namespace === 'hashbin' ? null : `${origin}/openapi.json`,
    llms_url: site.namespace === 'hashbin' ? null : `${origin}/llms.txt`,
    mcp_url: site.namespace === 'hashbin' ? null : `${origin}/mcp`,
    summary_url: site.summary_url,
    link_url: dba ? `${origin}/app.html#sites` : site.namespace === 'subetha' ? `${origin}/console/#devices` : `${origin}/app.html#devices`,
    deposit_url: site.namespace === 'subetha' ? `${origin}/console/#billing` : `${origin}/app.html#billing`,
    events_jwks_url: dba ? `${origin}/.well-known/jwks.json` : null
  };
}

/** All first-party sites, with absent interfaces represented explicitly by null. */
export function sitesDiscovery() { return { dba_sites: 1, sites: FIRST_PARTY.map(siteDiscovery) }; }

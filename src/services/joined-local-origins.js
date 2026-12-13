import { assert } from '../utils/errors.js';

const SITES = ['hashbin.org', 'cronly.org', 'subetha.us'];
const LEDGER = 'tally.devicebasedauth.org';

/**
 * Where to reach a sibling site. Its audience name stays the same everywhere; where its endpoints
 * live is configuration (PRINCIPLES.md §3.2.3, §3.3.4): SIBLING_ORIGINS, a JSON object from any
 * of the sibling names to an exact https origin, moves the ones it names (a self-hosted instance
 * pointing at its own siblings). In local mode LOCAL_JOINED_ORIGINS routes all three to loopback.
 */
export function joinedEndpoint(env, site, endpoint) {
  if (env.SIBLING_ORIGINS && !(env.ENVIRONMENT === 'local' && env.LOCAL_JOINED_ORIGINS)) return configuredEndpoint(env, site, endpoint);
  if (env.ENVIRONMENT !== 'local' || !env.LOCAL_JOINED_ORIGINS) return endpoint;
  let origins;
  try { origins = JSON.parse(env.LOCAL_JOINED_ORIGINS); } catch { /* validated below */ }
  assert(origins && typeof origins === 'object' && !Array.isArray(origins) && Object.keys(origins).every(name => SITES.includes(name) || name === LEDGER) && SITES.every(name => Object.hasOwn(origins, name)), 'invalid_local_origins', 'LOCAL_JOINED_ORIGINS must name all three siblings', 500);
  for (const origin of Object.values(origins)) {
    let url;
    try { url = new URL(origin); } catch { /* validated below */ }
    assert(typeof origin === 'string' && url && ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === origin, 'invalid_local_origins', 'Local sibling origins must be exact loopback HTTP origins', 500);
  }
  assert(SITES.includes(site.name) || site.name === LEDGER, 'invalid_local_origins', 'Unknown local sibling', 500);
  const url = new URL(endpoint);
  return `${origins[site.name] || 'http://localhost:8790'}${url.pathname}${url.search}${url.hash}`;
}

function configuredEndpoint(env, site, endpoint) {
  let origins;
  try { origins = JSON.parse(env.SIBLING_ORIGINS); } catch { /* validated below */ }
  assert(origins && typeof origins === 'object' && !Array.isArray(origins) && Object.keys(origins).every(name => SITES.includes(name) || name === LEDGER), 'invalid_sibling_origins', `SIBLING_ORIGINS must map sibling names (${[...SITES, LEDGER].join(', ')}) to origins`, 500);
  for (const origin of Object.values(origins)) {
    let url;
    try { url = new URL(origin); } catch { /* validated below */ }
    assert(typeof origin === 'string' && url && url.protocol === 'https:' && url.origin === origin, 'invalid_sibling_origins', 'Sibling origins must be exact https origins', 500);
  }
  if (!Object.hasOwn(origins, site.name)) return endpoint;
  const url = new URL(endpoint);
  return `${origins[site.name]}${url.pathname}${url.search}${url.hash}`;
}

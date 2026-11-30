import { assert } from '../utils/errors.js';

const SITES = ['hashbin.org', 'cronly.org', 'subetha.us'];

/** Route a real local stack through loopback while keeping production audience identities. */
export function joinedEndpoint(env, site, endpoint) {
  if (env.ENVIRONMENT !== 'local' || !env.LOCAL_JOINED_ORIGINS) return endpoint;
  let origins;
  try { origins = JSON.parse(env.LOCAL_JOINED_ORIGINS); } catch { /* validated below */ }
  assert(origins && typeof origins === 'object' && !Array.isArray(origins) && Object.keys(origins).length === SITES.length && SITES.every(name => Object.hasOwn(origins, name)), 'invalid_local_origins', 'LOCAL_JOINED_ORIGINS must name all three siblings', 500);
  for (const origin of Object.values(origins)) {
    let url;
    try { url = new URL(origin); } catch { /* validated below */ }
    assert(typeof origin === 'string' && url && ['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && url.origin === origin, 'invalid_local_origins', 'Local sibling origins must be exact loopback HTTP origins', 500);
  }
  assert(SITES.includes(site.name), 'invalid_local_origins', 'Unknown local sibling', 500);
  const url = new URL(endpoint);
  return `${origins[site.name]}${url.pathname}${url.search}${url.hash}`;
}

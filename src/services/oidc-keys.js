/**
 * Keys of outside OIDC issuers (task B17, VX5): discovery → jwks_uri → JWKS, cached per isolate
 * for ten minutes, refetched at most once a minute when a token names an unknown key (rotation).
 * Only https issuers on an allow-list the caller decides (an adapter's issuers) are ever fetched.
 */
import { vendorJson, VendorError } from '../providers/links/http.js';
import { assert } from '../utils/errors.js';
import { MINUTE } from '../utils/time.js';

const TTL_MS = 10 * MINUTE;
const REFRESH_MS = MINUTE;
const cache = new Map();

function httpsIssuer(issuer) { return issuer.startsWith('https://') ? issuer : `https://${issuer}`; }

async function load(configuration, fetcher) {
  const discovery = await vendorJson(fetcher, configuration);
  const jwksUri = discovery.jwks_uri;
  // The configuration URL is on an adapter's allow-list, so it is trusted for where the keys are.
  assert(typeof jwksUri === 'string' && jwksUri.startsWith('https://'), 'issuer_unavailable', 'The issuer\'s jwks_uri is not https', 502);
  const jwks = await vendorJson(fetcher, jwksUri);
  assert(Array.isArray(jwks.keys) && jwks.keys.length <= 100, 'issuer_unavailable', 'The issuer\'s JWKS is malformed', 502);
  return jwks;
}

/**
 * The JWKS named by a configuration document (OIDC discovery, RISC or SSF configuration). `kid`
 * (from the token header) forces a refresh when it is not in the cached set, at most once a minute.
 * @param {string} configuration the https URL of a document with `jwks_uri`
 * @param {{ fetcher: Function, kid?: string, now?: number, label?: string }} options
 */
export async function configuredJwks(configuration, { fetcher, kid, now = Date.now(), label = configuration }) {
  const entry = cache.get(configuration);
  const known = entry && entry.jwks.keys.some(k => k.kid === kid);
  if (entry && entry.at + TTL_MS > now && (known || kid === undefined || entry.at + REFRESH_MS > now)) return entry.jwks;
  try {
    const jwks = await load(configuration, fetcher);
    cache.set(configuration, { jwks, at: now });
    return jwks;
  } catch (error) {
    if (entry && entry.at + TTL_MS > now) return entry.jwks;
    if (error instanceof VendorError) assert(false, 'issuer_unavailable', `Could not read the keys of ${label}`, 502);
    throw error;
  }
}

/**
 * The JWKS of an OIDC issuer, through its discovery document.
 * @param {string} issuer
 * @param {{ fetcher: Function, kid?: string, now?: number }} options
 */
export function issuerJwks(issuer, options) {
  const base = httpsIssuer(issuer).replace(/\/$/, '');
  return configuredJwks(`${base}/.well-known/openid-configuration`, { ...options, label: issuer });
}

/** Tests: forget cached keys. */
export function clearIssuerKeys() { cache.clear(); }

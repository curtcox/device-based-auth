/**
 * Keys of outside OIDC issuers (STATUS B17, VX5): discovery → jwks_uri → JWKS, cached per isolate
 * for ten minutes, refetched at most once a minute when a token names an unknown key (rotation).
 * Only https issuers on an allow-list the caller decides (an adapter's issuers) are ever fetched.
 */
import { vendorJson, VendorError } from '../providers/links/http.js';
import { assert } from '../utils/errors.js';

const TTL_MS = 10 * 60000;
const REFRESH_MS = 60000;
const cache = new Map();

function httpsIssuer(issuer) { return issuer.startsWith('https://') ? issuer : `https://${issuer}`; }

async function load(issuer, fetcher) {
  const base = httpsIssuer(issuer).replace(/\/$/, '');
  const discovery = await vendorJson(fetcher, `${base}/.well-known/openid-configuration`);
  const jwksUri = discovery.jwks_uri;
  // The issuer is on an adapter's allow-list, so its own discovery document is trusted for where its keys are.
  assert(typeof jwksUri === 'string' && jwksUri.startsWith('https://'), 'issuer_unavailable', 'The issuer\'s jwks_uri is not https', 502);
  const jwks = await vendorJson(fetcher, jwksUri);
  assert(Array.isArray(jwks.keys) && jwks.keys.length <= 100, 'issuer_unavailable', 'The issuer\'s JWKS is malformed', 502);
  return jwks;
}

/**
 * The JWKS of an issuer. `kid` (from the token header) forces a refresh when it is not in the
 * cached set, at most once a minute.
 * @param {string} issuer
 * @param {{ fetcher: Function, kid?: string, now?: number }} options
 */
export async function issuerJwks(issuer, { fetcher, kid, now = Date.now() }) {
  const entry = cache.get(issuer);
  const known = entry && entry.jwks.keys.some(k => k.kid === kid);
  if (entry && entry.at + TTL_MS > now && (known || kid === undefined || entry.at + REFRESH_MS > now)) return entry.jwks;
  try {
    const jwks = await load(issuer, fetcher);
    cache.set(issuer, { jwks, at: now });
    return jwks;
  } catch (error) {
    if (entry && entry.at + TTL_MS > now) return entry.jwks;
    if (error instanceof VendorError) assert(false, 'issuer_unavailable', `Could not read the keys of ${issuer}`, 502);
    throw error;
  }
}

/** Tests: forget cached keys. */
export function clearIssuerKeys() { cache.clear(); }

/**
 * Identity Assertion JWT Authorization Grants (ID-JAG) for Enterprise Managed Auth (task B17
 * VX6, todo/anthropic_integration.md §10, AN10): `grant_type=urn:ietf:params:oauth:grant-type:
 * jwt-bearer` with an `oauth-id-jag+jwt` assertion from an issuer an account registered (Claude
 * or the owner's IdP). The same rule as every inbound assertion (assertions.js): it reaches only a
 * client the account already connected, never creates anything, and yields a 15-minute token.
 *
 * Checks, in this order, each refusing with invalid_grant: the issuer is exactly one an account
 * registered (decided before any key is fetched); keys only from `<iss>/.well-known/openid-
 * configuration` → `jwks_uri`; ES256 or RS256; `typ` `oauth-id-jag+jwt`; `aud` is DBA's issuer;
 * `client_id` is the requesting client; `sub`, `jti` and `email` present; time within 60 s; the
 * `jti` used once (the account's `jagjti:` rows); the email is the account's verified address.
 */
import { decodeJws } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { assert } from '../utils/errors.js';
import { issuerJwks } from '../services/oidc-keys.js';
import { HOUR_SECONDS } from '../utils/time.js';
import { refuse } from './assertions.js';

export const JWT_BEARER = 'urn:ietf:params:oauth:grant-type:jwt-bearer';
const ID_JAG_TYP = 'oauth-id-jag+jwt';
const CLAUDE_ISSUER = /^https:\/\/identity\.anthropic\.com\/issuers\/[A-Za-z0-9_-]{1,100}$/;
// An ID-JAG is a short-lived grant; anything meant to live longer than this is refused.
const MAX_LIFETIME = HOUR_SECONDS;

/** Validate an issuer an owner registers: { issuer, kind: "claude" | "idp" }. */
export function cleanAssertionIssuer(input) {
  assert(typeof input === 'string' && input.length <= 300, 'invalid_issuer', 'issuer must be the issuer URL of the ID-JAG assertions');
  let url;
  try { url = new URL(input); } catch { assert(false, 'invalid_issuer', 'issuer must be an https URL'); }
  assert(url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password && !url.port && url.href.replace(/\/$/, '') === input.replace(/\/$/, ''), 'invalid_issuer', 'issuer must be a plain https URL (no port, query or fragment), written as the assertions name it');
  return { issuer: input, kind: CLAUDE_ISSUER.test(input) ? 'claude' : 'idp' };
}

/** The unverified issuer of an assertion, for the registry lookup that must come first. */
export function assertionIssuer(assertion) {
  if (typeof assertion !== 'string' || !assertion || assertion.length > 16384) throw refuse('assertion is required');
  let decoded;
  try { decoded = decodeJws(assertion, 16384); } catch { throw refuse('assertion is not a JWT'); }
  if (typeof decoded.payload.iss !== 'string') throw refuse('assertion has no issuer');
  return { issuer: decoded.payload.iss, kid: decoded.header.kid };
}

/** Verify an ID-JAG from a registered issuer for `clientId`; returns its claims. */
export async function verifyIdJag(assertion, { issuer, kid, audience, clientId, fetcher }) {
  const jwks = await issuerJwks(issuer, { fetcher, kid });
  let claims;
  try { ({ payload: claims } = await verifyJwt(assertion, jwks, { issuer, audience, algs: ['ES256', 'RS256'], typ: ID_JAG_TYP, skew: 60, maxLifetime: MAX_LIFETIME })); }
  catch (error) { throw refuse(`The assertion was refused (${error.message})`); }
  if (Array.isArray(claims.aud) && claims.aud.length !== 1) throw refuse('The assertion must be for devicebasedauth.org alone');
  if (claims.client_id !== clientId) throw refuse('The assertion was issued for another client');
  if (typeof claims.sub !== 'string' || !claims.sub) throw refuse('The assertion has no sub');
  if (typeof claims.jti !== 'string' || !claims.jti || claims.jti.length > 256) throw refuse('The assertion needs a jti');
  if (typeof claims.email !== 'string' || !claims.email || claims.email_verified === false) throw refuse('The assertion needs a verified email');
  return claims;
}

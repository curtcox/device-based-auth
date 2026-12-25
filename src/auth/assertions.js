/**
 * Inbound assertion exchange (task B17 VX6; todo/vendor_integrations.md §4 VX6,
 * todo/microsoft_integration.md §10.1, todo/google_integration.md §12.1). An MCP client that
 * already holds a vendor's token for its user (an Entra access token for DBA's API from a
 * declarative agent configured for Entra SSO; a Google ID token from the Workspace add-on) trades
 * it at `/oauth/token` (RFC 8693) for a site's connector token, without a consent screen.
 *
 * The rule: an assertion only maps to an **existing linked identity** (VX7) whose account already
 * holds a live **connector record** for the requesting client; it never creates an account, a
 * link, a record or a grant. Tokens from this path last 15 minutes and come without a refresh
 * token, so leaving the vendor's tenant ends access within that time. Claude's ID-JAG (AN10)
 * comes later on the same path: it needs registered issuers and matches by email.
 */
import { decodeJws } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { ApiError } from '../utils/errors.js';
import { issuerJwks } from '../services/oidc-keys.js';
import { DAY_SECONDS } from '../utils/time.js';
import { UUID } from '../utils/ids.js';

export const TOKEN_EXCHANGE = 'urn:ietf:params:oauth:grant-type:token-exchange';
export const ACCESS_TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
export const SUBJECT_TOKEN_TYPES = Object.freeze(['urn:ietf:params:oauth:token-type:access_token', 'urn:ietf:params:oauth:token-type:id_token', 'urn:ietf:params:oauth:token-type:jwt']);
/** Connector tokens obtained from an assertion last 15 minutes (AN10, MS §10.1). */
export const ASSERTION_TOKEN_SECONDS = 900;
// Entra access tokens last 60–90 minutes; nothing this path accepts should be older than a day.
const MAX_ASSERTION_LIFETIME = DAY_SECONDS;
const ENTRA_ISSUER = /^https:\/\/login\.microsoftonline\.com\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/v2\.0$/;

const audiences = (env, name) => String(env[name] ?? '').split(',').map(a => a.trim()).filter(Boolean);

/**
 * One adapter per assertion kind: which issuers it takes (decided before any key is fetched),
 * the audiences DBA registered with that vendor (unset: the kind is off), and the linked identity
 * a verified token names.
 */
const ASSERTION_ADAPTERS = Object.freeze([
  {
    kind: 'entra',
    // DBA's operator app API (api://devicebasedauth.org) and its app id, once MS1 registers it.
    audiences: env => audiences(env, 'ENTRA_SSO_AUDIENCES'),
    takes: iss => ENTRA_ISSUER.test(iss),
    identity(claims) {
      const tid = ENTRA_ISSUER.exec(claims.iss)[1];
      if (claims.tid !== tid || typeof claims.oid !== 'string' || !UUID.test(claims.oid)) return null;
      return { provider: 'microsoft', instance: tid, subject: claims.oid };
    }
  },
  {
    kind: 'google',
    // The Workspace add-on's client id(s) (GO8), the audience of the ID tokens Google signs for it.
    audiences: env => audiences(env, 'GOOGLE_ADDON_AUDIENCES'),
    takes: iss => iss === 'https://accounts.google.com' || iss === 'accounts.google.com',
    identity(claims) {
      if (typeof claims.sub !== 'string' || !/^[0-9]{1,255}$/.test(claims.sub)) return null;
      return { provider: 'google', instance: 'accounts.google.com', subject: claims.sub };
    }
  }
]);

/** Is any assertion kind configured (for discovery's grant_types_supported)? */
export const assertionsEnabled = env => ASSERTION_ADAPTERS.some(a => a.audiences(env).length);

/** A refusal of a presented assertion, as RFC 7523 words it. */
export const refuse = description => new ApiError(400, 'invalid_grant', description);

/**
 * Verify a subject token and return the linked identity it names: { kind, identity }. Throws
 * ApiError invalid_grant for anything else (unknown or unconfigured issuer, bad signature,
 * audience, time, or claims).
 */
export async function verifyAssertion(env, subjectToken, { fetcher }) {
  if (typeof subjectToken !== 'string' || !subjectToken || subjectToken.length > 16384) throw refuse('subject_token is required');
  let header; let unverified;
  try { ({ header, payload: unverified } = decodeJws(subjectToken, 16384)); } catch { throw refuse('subject_token is not a JWT'); }
  const adapter = typeof unverified.iss === 'string' ? ASSERTION_ADAPTERS.find(a => a.takes(unverified.iss)) : undefined;
  const wanted = adapter?.audiences(env) ?? [];
  if (!adapter || !wanted.length) throw refuse('devicebasedauth.org does not take tokens from this issuer');
  const jwks = await issuerJwks(unverified.iss, { fetcher, kid: header.kid });
  let claims;
  try { ({ payload: claims } = await verifyJwt(subjectToken, jwks, { issuer: unverified.iss, audience: wanted, algs: ['RS256', 'ES256'], maxLifetime: MAX_ASSERTION_LIFETIME })); }
  catch (error) { throw refuse(`The subject token was refused (${error.message})`); }
  const identity = adapter.identity(claims);
  if (!identity) throw refuse('The subject token does not name a user');
  return { kind: adapter.kind, identity };
}

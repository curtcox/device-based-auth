/**
 * The shared Shared Signals receiver (task B17 VX7; todo/vendor_integrations.md §4,
 * todo/google_integration.md §13.3): `POST /api/v1/ssf/<provider>` takes RFC 8417 Security Event
 * Tokens pushed per RFC 8935, from any provider whose descriptor has an `ssf` block (Google's RISC
 * stream now; Entra if it ever transmits). Events about a linked identity go to its account
 * (AccountIdentitySignals); events about anyone else are discarded unread. Used only for security.
 */
import { decodeJws } from '../../packages/verify/src/jose.js';
import { verifyJwt } from '../../packages/verify/src/jwt.js';
import { provider as providerDescriptor } from '../providers/registry.js';
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { configuredJwks } from './oidc-keys.js';
import { identityAccount, identityIndexKey, cleanIdentity } from './identities.js';
import { DAY_SECONDS } from '../utils/time.js';

const RISC = 'https://schemas.openid.net/secevent/risc/event-type/';
const CAEP = 'https://schemas.openid.net/secevent/caep/event-type/';
const SSF = 'https://schemas.openid.net/secevent/ssf/event-type/';

/** Event type → what it means for a linked identity (identity-signals.js). Others are ignored. */
export const SIGNALS = Object.freeze({
  [`${RISC}sessions-revoked`]: 'refresh',
  [`${RISC}tokens-revoked`]: 'refresh',
  [`${RISC}account-credential-change-required`]: 'refresh',
  [`${CAEP}session-revoked`]: 'refresh',
  [`${CAEP}credential-change`]: 'refresh',
  [`${RISC}account-disabled`]: 'disabled',
  [`${RISC}account-purged`]: 'disabled',
  [`${RISC}account-enabled`]: 'enabled',
  [`${RISC}verification`]: 'verification',
  [`${SSF}verification`]: 'verification'
});
const MAX_SET_BYTES = 16384;

/** An RFC 8935 error: 400 with `err` (its codes) beside DBA's own `error` and `code`. */
function refuse(err, description, status = 400) {
  return new ApiError(status, err, description, { err, description });
}

/**
 * The subject of an event: RISC puts `subject` in the event (subject_type "iss-sub"); SSF puts
 * `sub_id` at the top (format "iss_sub") or a `subject` in the event. Only issuer + subject pairs
 * are used; email and phone subjects never match an identity.
 */
export function eventSubject(payload, event) {
  for (const s of [event?.subject, payload.sub_id]) {
    if (!s || typeof s !== 'object') continue;
    const format = s.subject_type ?? s.format;
    if ((format === 'iss-sub' || format === 'iss_sub') && typeof s.iss === 'string' && typeof s.sub === 'string') return { iss: s.iss, sub: s.sub };
  }
  return null;
}

/**
 * Verify one SET for a provider and apply its events. Returns { accepted, applied: [...] }; the
 * route answers 202 with no body whatever happened to the events, so a transmitter learns nothing
 * about who is linked.
 */
export async function receiveSecurityEvent(env, providerId, set) {
  const spec = providerDescriptor(providerId)?.ssf;
  if (!spec) throw new ApiError(404, 'not_found', 'No security event stream for this provider');
  const audiences = String(env[spec.audiences] ?? '').split(',').map(a => a.trim()).filter(Boolean);
  if (!audiences.length) throw new ApiError(404, 'ssf_not_configured', 'This provider\'s security event stream is not configured');
  if (typeof set !== 'string' || !set.length || set.length > MAX_SET_BYTES) throw refuse('invalid_request', 'The body must be one Security Event Token');
  let header; let unverified;
  try { ({ header, payload: unverified } = decodeJws(set, MAX_SET_BYTES)); } catch { throw refuse('invalid_request', 'The body is not a JWT'); }
  if (!spec.issuers.includes(unverified.iss)) throw refuse('invalid_issuer', 'The token\'s issuer is not this provider');
  const jwks = await configuredJwks(spec.configuration, { fetcher: vendorFetch(env), kid: header.kid, label: providerId });
  let payload;
  // SETs carry no exp (RFC 8417 §2.2): iat must be within a day, and jti is deduplicated.
  try { ({ payload } = await verifyJwt(set, jwks, { issuer: unverified.iss, audience: audiences, algs: ['RS256', 'ES256'], skew: 300, requireExp: false })); }
  catch (error) { throw refuse(error.message === 'wrong_audience' ? 'invalid_audience' : 'authentication_failed', `The token was refused (${error.message})`); }
  if (typeof payload.jti !== 'string' || !payload.jti || payload.jti.length > 256 || !payload.events || typeof payload.events !== 'object') throw refuse('invalid_request', 'A Security Event Token needs jti and events');
  if (!(Number.isFinite(payload.iat) && payload.iat > Date.now() / 1000 - DAY_SECONDS)) throw refuse('invalid_request', 'The token is more than a day old');
  const applied = [];
  for (const [type, event] of Object.entries(payload.events).slice(0, 8)) {
    const signal = SIGNALS[type];
    if (!signal || signal === 'verification') { applied.push({ event: type, signal: signal ?? 'ignored' }); continue; }
    const subject = eventSubject(payload, event);
    const identity = subject && spec.identity && spec.issuers.includes(subject.iss) ? { ...spec.identity, subject: subject.sub } : null;
    let key = null;
    try { key = identity ? identityIndexKey(cleanIdentity(identity)) : null; } catch { key = null; }
    const account = key ? await identityAccount(env, identity) : null;
    if (!account) { applied.push({ event: type, signal, applied: false }); continue; }
    const reason = typeof event?.reason === 'string' ? event.reason.slice(0, 40) : undefined;
    const result = await rpc(env.ACCOUNTS, account, 'identity-signal', { key, signal, jti: `${payload.jti}#${type}`, event: type.slice(type.lastIndexOf('/') + 1), ...(reason ? { reason } : {}) });
    applied.push({ event: type, signal, ...result });
  }
  return { accepted: true, applied };
}

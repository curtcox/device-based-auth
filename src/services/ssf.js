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
import { identityAccount, identityIndexKey, cleanIdentity } from './identity-key.js';
import { DAY_SECONDS } from '../utils/time.js';

const RISC = 'https://schemas.openid.net/secevent/risc/event-type/';
const CAEP = 'https://schemas.openid.net/secevent/caep/event-type/';
const SSF = 'https://schemas.openid.net/secevent/ssf/event-type/';

/** Event type → what it means for a linked identity (identity-signals.js). Others are ignored. */
const SIGNALS = Object.freeze({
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
function eventSubject(payload, event) {
  for (const s of [event?.subject, payload.sub_id]) {
    if (!s || typeof s !== 'object') continue;
    const format = s.subject_type ?? s.format;
    if ((format === 'iss-sub' || format === 'iss_sub') && typeof s.iss === 'string' && typeof s.sub === 'string') return { iss: s.iss, sub: s.sub };
  }
  return null;
}

/** A provider's stream settings, with the audiences its tokens may name. */
function streamSettings(env, providerId) {
  const spec = providerDescriptor(providerId)?.ssf;
  if (!spec) throw new ApiError(404, 'not_found', 'No security event stream for this provider');
  const audiences = String(env[spec.audiences] ?? '').split(',').map(a => a.trim()).filter(Boolean);
  if (!audiences.length) throw new ApiError(404, 'ssf_not_configured', 'This provider\'s security event stream is not configured');
  return { spec, audiences };
}

/** The payload of a genuine, recent SET from this provider; refuses any other. */
async function verifiedSet(env, providerId, { spec, audiences }, set) {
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
  return payload;
}

/** The account an event's subject is linked to: { account, key }, or null. */
async function subjectAccount(env, spec, subject) {
  if (!subject || !spec.identity || !spec.issuers.includes(subject.iss)) return null;
  const identity = { ...spec.identity, subject: subject.sub };
  let key;
  try { key = identityIndexKey(cleanIdentity(identity)); } catch { return null; }
  const account = key && await identityAccount(env, identity);
  return account ? { account, key } : null;
}

/** Apply one event; returns what was done with it. */
async function applyEvent(env, spec, payload, type, event) {
  const signal = SIGNALS[type];
  if (!signal || signal === 'verification') return { event: type, signal: signal ?? 'ignored' };
  const linked = await subjectAccount(env, spec, eventSubject(payload, event));
  if (!linked) return { event: type, signal, applied: false };
  const reason = typeof event?.reason === 'string' ? event.reason.slice(0, 40) : undefined;
  const result = await rpc(env.ACCOUNTS, linked.account, 'identity-signal', { key: linked.key, signal, jti: `${payload.jti}#${type}`, event: type.slice(type.lastIndexOf('/') + 1), ...(reason ? { reason } : {}) });
  return { event: type, signal, ...result };
}

/**
 * Verify one SET for a provider and apply its events. Returns { accepted, applied: [...] }; the
 * route answers 202 with no body whatever happened to the events, so a transmitter learns nothing
 * about who is linked.
 */
export async function receiveSecurityEvent(env, providerId, set) {
  const settings = streamSettings(env, providerId);
  const payload = await verifiedSet(env, providerId, settings, set);
  const applied = [];
  for (const [type, event] of Object.entries(payload.events).slice(0, 8)) applied.push(await applyEvent(env, settings.spec, payload, type, event));
  return { accepted: true, applied };
}

/**
 * What enroll() may be asked for, and the signed request it becomes. An option this SDK does not
 * know is refused, never dropped: a site that names the account that must approve has to be able
 * to rely on it (todo/right_account.md `^ra-sdk`).
 */
import { signJws } from '../verify/src/jose.js';
import { DBAError } from './error.js';

const ASKED = ['aud', 'grants', 'device', 'lifetime_seconds', 'confirm', 'manifest', 'link_home', 'account', 'owner_of'];
const OPTIONS = ['popup', 'onApprovalUrl', 'timeoutMs', 'enrollmentToken'];
const MAX_WAIT_MS = 96 * 3600000;

const refuse = message => { throw new DBAError(message, 'invalid_request'); };

function onlyKnown(given, known, what) {
  const unknown = Object.keys(given).filter(name => !known.includes(name));
  if (unknown.length) refuse(`${what} has no ${unknown.join(', ')}; it takes ${known.join(', ')}`);
}

/** Check who must approve: an account id, or the owner of a site, and neither with an enrollment token. */
function checkApprover({ account, owner_of }, { enrollmentToken }) {
  if (account !== undefined && (typeof account !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(account))) refuse('account is the account id that must approve');
  if (owner_of !== undefined && (typeof owner_of !== 'string' || !owner_of)) refuse('owner_of is the hostname of a registered site');
  if (account !== undefined && owner_of !== undefined) refuse('Say who must approve with account or owner_of, not both');
  if (enrollmentToken && (account ?? owner_of) !== undefined) refuse('With an enrollment token nobody approves: leave out account and owner_of');
}

/** How long the server keeps asking, in seconds, for a wait of `timeoutMs`. */
export function approvalSeconds(timeoutMs) {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_WAIT_MS) throw new DBAError('Approval timeout must be positive and at most 96 hours', 'invalid_timeout');
  return Math.ceil(timeoutMs / 1000);
}

/** Refuse a request that cannot be kept, before a key is made or anything is sent. Returns the approval window in seconds. */
export function checkEnrollment(request, options) {
  onlyKnown(request, ASKED, 'An enrollment request');
  onlyKnown(options, OPTIONS, "enroll()'s second argument");
  checkApprover(request, options);
  // A browser can enforce only server latency (net.server, B10 N7).
  if ((request.grants || []).some(g => g?.net?.server?.addresses || g?.net?.server?.route)) throw new DBAError('A browser cannot check server addresses or relays (net.server.addresses, net.server.route); enroll this device without them', 'server_rules_unenforceable');
  return approvalSeconds(options.timeoutMs);
}

/** The enrollment request (dba-enroll+jwt), signed by the slot's key. */
export function signEnrollmentRequest(request, { privateKey, publicJwk }) {
  onlyKnown(request, ASKED, 'An enrollment request');
  const { aud, grants, manifest, lifetime_seconds, confirm, link_home, account } = request;
  const device = { name: defaultDeviceName(), kind: 'browser', ...request.device, key_protection: 'webcrypto-nonextractable' };
  return signJws({ typ: 'dba-enroll+jwt', jwk: publicJwk }, {
    iat: Math.floor(Date.now() / 1000), ...(aud ? { aud } : {}), ...(grants ? { grants } : {}), ...(manifest ? { manifest, requested_by: location.origin } : {}), device,
    ...(lifetime_seconds ? { lifetime_seconds } : {}), ...(confirm ? { confirm } : {}), ...(link_home ? { prior_credential: link_home.credential, link_home: true } : {}),
    ...(account ? { requested_account: account } : {}), return_origin: location.origin
  }, privateKey);
}

function defaultDeviceName() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
  const os = /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : /Mac OS X/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  return `${browser}${os ? ` on ${os}` : ''} (${location.host})`;
}

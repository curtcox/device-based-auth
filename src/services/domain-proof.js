import { signToken, verifyToken } from '../auth/tokens.js';
import { AUDIENCE_NAME } from '../durable-objects/registry/audiences.js';
import { assert, readJson } from '../utils/errors.js';

const FORMAT = 'dba-domain-proof/1';
const PREFIX = 'dbadp_';
const PATH = '/.well-known/devicebasedauth.json';
const LIFETIME_SECONDS = 900;
const LOOPBACK = /^(?:[a-z0-9-]+\.)?localhost(?::\d{1,5})?$/;

/** Return the only URL at which DBA accepts a proof for this audience. */
export function domainProofUrl(env, hostname) {
  const local = LOOPBACK.test(hostname);
  assert(AUDIENCE_NAME.test(hostname) && (!local || env.ENVIRONMENT === 'local'),
    'invalid_audience', 'Use a lower-case public hostname');
  return `${local ? 'http' : 'https'}://${hostname}${PATH}`;
}

/** Issue a public challenge bound to the caller's account and the exact hostname. */
export async function domainProofInstructions(env, hostname, account) {
  const url = domainProofUrl(env, hostname);
  const expires_at = Math.floor(Date.now() / 1000) + LIFETIME_SECONDS;
  // Independently issued proofs need different ETags even within the same second.
  const challenge = await signToken(PREFIX, { hostname, account, exp: expires_at, nonce: crypto.randomUUID() }, env.TOKEN_SIGNING_KEY);
  return { url, expires_at, document: { format: FORMAT, hostname, account, challenge, expires_at } };
}

/** Why the signed challenge in a proof document does not prove this host for this account, or null. */
function challengeProblem(challenge, document, hostname, account) {
  if (!challenge || challenge.exp <= Math.floor(Date.now() / 1000)) return 'invalid_or_expired_challenge';
  if (document.expires_at !== challenge.exp) return 'invalid_document';
  if (challenge.hostname !== hostname) return 'hostname_mismatch';
  if (challenge.account !== account) return 'account_mismatch';
  return null;
}

/** Check the current HTTPS document. The response never exposes data supplied by the site. */
export async function checkDomainProof(env, hostname, account, { legacy = false } = {}) {
  const url = domainProofUrl(env, hostname);
  const unverified = reason => ({ url, verified: false, reason });
  let response;
  try {
    response = await (env.DOMAIN_FETCH || fetch)(url, {
      redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000)
    });
  } catch { return unverified('unreachable'); }
  if (!response.ok) {
    await response.body?.cancel();
    return unverified(response.status === 404 ? 'missing' : 'http_error');
  }
  let document;
  try { document = await readJson(response, 4096); } catch { return unverified('invalid_document'); }
  if (document.account !== account) return unverified('account_mismatch');
  if (legacy && document.format === undefined && document.challenge === undefined && document.hostname === undefined) {
    return { url, verified: true, method: 'legacy' };
  }
  if (document.format !== FORMAT) return unverified('invalid_document');
  if (document.hostname !== hostname) return unverified('hostname_mismatch');
  const challenge = await verifyToken(document.challenge, PREFIX, env.TOKEN_SIGNING_KEY, 2048);
  const problem = challengeProblem(challenge, document, hostname, account);
  if (problem) return unverified(problem);
  return { url, verified: true, method: 'challenge', expires_at: challenge.exp };
}

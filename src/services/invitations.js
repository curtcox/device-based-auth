import { assert } from '../utils/errors.js';
import { signToken, verifyToken } from '../auth/tokens.js';
import { validateIssue } from './credentials.js';
import { DAY_SECONDS } from '../utils/time.js';

export const INVITATION_PREFIX = 'inv_';
export const INVITATION_SECONDS = Object.freeze({ default: 7 * DAY_SECONDS, max: 30 * DAY_SECONDS });

/**
 * An invitation (spec/home-links.md, todo/device_principals.md DP1): an account's signed offer of
 * audiences and grants, for a device to enroll with. The enrollment it starts can be approved only
 * by that account, and asks for exactly what was offered, so neither a stranger's approval nor a
 * wider request can be substituted. Nothing is stored: the offer travels in the token.
 */
export async function makeInvitation(env, account, body) {
  assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'Send { aud, grants, lifetime_seconds?, expires_in_seconds? }');
  const validated = await validateIssue(env, { aud: body.aud, grants: body.grants, lifetime_seconds: body.lifetime_seconds }, account);
  const seconds = body.expires_in_seconds ?? INVITATION_SECONDS.default;
  assert(Number.isSafeInteger(seconds) && seconds >= 300 && seconds <= INVITATION_SECONDS.max, 'invalid_request', `expires_in_seconds must be 300–${INVITATION_SECONDS.max}`);
  const exp = Math.floor(Date.now() / 1000) + seconds;
  const offer = { acct: account, aud: validated.aud, grants: body.grants, lifetime: validated.lifetime, exp };
  return { invitation: await signToken(INVITATION_PREFIX, offer, env.TOKEN_SIGNING_KEY), account, aud: offer.aud, grants: offer.grants, lifetime_seconds: offer.lifetime, expires_at: exp };
}

/**
 * Apply an enrollment request's `invitation` to its payload: pin the account, and take the
 * offered audiences, grants and lifetime (a request that names other ones is refused).
 */
export async function applyInvitation(env, payload) {
  const offer = await verifyToken(payload.invitation, INVITATION_PREFIX, env.TOKEN_SIGNING_KEY, 65536);
  assert(offer, 'invalid_invitation', 'The invitation is invalid or has expired; ask for a new one');
  const same = (asked, offered) => asked === undefined || JSON.stringify(asked) === JSON.stringify(offered);
  assert(same(payload.aud, offer.aud) && same(payload.grants, offer.grants) && same(payload.requested_account, offer.acct), 'invalid_invitation', 'An enrollment with an invitation asks for what it offers: leave aud, grants and requested_account out, or send them unchanged');
  return { ...payload, aud: offer.aud, grants: offer.grants, requested_account: offer.acct, lifetime_seconds: payload.lifetime_seconds ?? offer.lifetime };
}

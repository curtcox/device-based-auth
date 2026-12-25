/**
 * What an authorization request asks for beyond its client and scope (OpenID Connect Core §3.1.2.1,
 * §3.1.2.2, §5.5.1; todo/right_account.md `^ra-site`): the one account a site signs in, and whether
 * the person may be asked anything. A site names the account with `claims` or `id_token_hint`; the
 * consent page and the device sign-in carry it on as `sub`.
 */
import { assert } from '../utils/errors.js';
import { isAccountId } from '../utils/ids.js';
import { decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { issuerName, jwks } from '../services/issuer.js';
import { lastConfirmedAt, recentlySignedIn, requireRecentSignIn } from '../auth/reverify.js';

export const PROMPTS = Object.freeze(['none', 'login', 'consent', 'select_account']);

export const prompts = params => String(params.prompt ?? '').split(' ').filter(Boolean);

/**
 * `prompt=login`: the person has to confirm it is them, as for a change to their account. The
 * request passes through their browser, which could leave `prompt` out, so the ID token says when
 * they did (`dba_confirmed_at`) and a site that asked checks that it is there.
 * @returns {{ dba_confirmed_at?: number }} what the sign-in's code carries
 */
export function confirmedForSite(params, auth, now) {
  if (!prompts(params).includes('login')) return {};
  requireRecentSignIn(auth, 'sign in to a site that asks you to confirm it is you');
  return { dba_confirmed_at: Math.floor(lastConfirmedAt(auth, now) / 1000) };
}

/** What a site hears when the person goes back: that they declined, or that they never confirmed it was them. */
export const declinedAnswer = (params, auth) => (prompts(params).includes('login') && !recentlySignedIn(auth)
  ? { error: 'login_required', error_description: 'The person did not confirm it was them' } : { error: 'access_denied' });

/** The `claims` parameter: JSON in an address, or already an object in a JSON body. */
function claimsObject(claims) {
  if (claims === undefined) return {};
  let parsed = claims;
  if (typeof claims === 'string') { try { parsed = JSON.parse(claims); } catch { parsed = null; } }
  assert(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'invalid_request', 'claims must be a JSON object');
  return parsed;
}

/** The value or values one claim request names, as a list. */
const valuesOf = asked => (asked?.value !== undefined ? [asked.value] : Array.isArray(asked?.values) ? asked.values : []);

/** Who an ID token this service issued was about. An expired one still says (§3.1.2.2). */
async function hinted(env, token, device) {
  let payload = null;
  try {
    const { header } = decodeJws(token);
    const key = header.typ === 'JWT' && jwks(env).keys.find(k => k.kid === header.kid);
    payload = key ? (await verifyJws(token, key))?.payload : null;
  } catch { /* not one of ours */ }
  assert(payload?.iss === issuerName(env), 'invalid_request', 'id_token_hint is not an ID token from this service');
  return device ? payload.sub : payload.acct;
}

/**
 * The account (or, for a site that signs devices in, the device) this sign-in must be, and the
 * assurance it must have.
 * @param {{ device?: boolean }} [site]
 * @returns {Promise<{ sub: string | null, acr_values: string }>}
 */
export async function wantedSignIn(env, params, { device = false } = {}) {
  const claims = claimsObject(params.claims);
  const named = new Set([...valuesOf(claims.id_token?.sub), ...valuesOf(claims.userinfo?.sub)]);
  if (params.sub !== undefined) named.add(params.sub);
  if (params.id_token_hint !== undefined) named.add(await hinted(env, params.id_token_hint, device));
  assert(named.size <= 1, 'invalid_request', 'A sign-in can name one sub only');
  const [sub = null] = named;
  assert(sub === null || isAccountId(sub), 'invalid_request', 'The sub asked for is not an account id');
  // An essential acr must be met or the sign-in refused (§5.5.1.1), which acr_values already does here.
  const acr = claims.id_token?.acr?.essential === true ? valuesOf(claims.id_token.acr) : [];
  return { sub, acr_values: acr.length ? acr.join(' ') : String(params.acr_values ?? '') };
}

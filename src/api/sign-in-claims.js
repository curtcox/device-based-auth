import { assert } from '../utils/errors.js';

const LIMITS = { name: 100, email: 254, github: 39 };
const SCOPE_OF = { name: 'profile', email: 'email', github: 'github' };
/** Granted only when the person shares the value. */
export const PERSONAL_SCOPES = ['email', 'github'];
// Control characters and the invisible ones that reorder or hide text.
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/**
 * What the person agreed to tell a site about themselves (^sign-in-claims-build): the consent page
 * sends back the exact values it showed, `share: { name?, email?, github? }`, each only for a scope
 * the site asked for. Returns the values to look up, or null when there are none.
 */
export function agreedClaims(share, scopes) {
  if (share === undefined || share === null) return null;
  assert(typeof share === 'object' && !Array.isArray(share), 'invalid_share', 'share must be an object with name, email or github');
  const agreed = Object.entries(share).map(([claim, value]) => {
    assert(Object.hasOwn(SCOPE_OF, claim) && scopes.includes(SCOPE_OF[claim]), 'invalid_share', `share names ${JSON.stringify(claim)}, which this site did not ask for`);
    const text = typeof value === 'string' ? value.trim() : '';
    assert(text && text.length <= LIMITS[claim] && !HIDDEN.test(text), 'invalid_share', `share.${claim} must be plain text of 1 to ${LIMITS[claim]} characters`);
    return [claim, text];
  });
  return agreed.length ? Object.fromEntries(agreed) : null;
}

/** The scopes a sign-in ends with: email and github only when their value is shared. */
export const grantedScopes = (scopes, agreed) => scopes.filter(s => !PERSONAL_SCOPES.includes(s) || agreed?.[s]);

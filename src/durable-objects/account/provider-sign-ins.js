/**
 * The Google and GitHub sign-ins (Clerk users) that open an account, as its profile records them:
 * `sign_ins` ([{ sub, linked_at }]) are the linked ones. An account that began with a sign-in is
 * opened by that one too, without a record, unless it was moved to another account (`linked_to`)
 * or its Clerk user was deleted (`sign_in_gone`).
 */

/** Linked sign-ins, also of a profile written when there could be only one (`clerk_sub`). */
export const linkedSignIns = profile => profile?.sign_ins ?? (profile?.clerk_sub ? [{ sub: profile.clerk_sub }] : []);

/** The profile with these linked sign-ins. */
export function withSignIns({ clerk_sub: _one, sign_ins: _before, ...rest }, sign_ins) {
  return sign_ins.length ? { ...rest, sign_ins } : rest;
}

/** Does this linked sign-in open the account? */
export const opensFor = (profile, sub) => linkedSignIns(profile).some(s => s.sub === sub);

/** Does the sign-in the account began with still open it? */
export const ownSignIn = profile => profile?.created_via !== 'signup' && !profile?.linked_to && !profile?.sign_in_gone;

/** Does any Google or GitHub sign-in open the account? */
export const anySignIn = profile => ownSignIn(profile) || linkedSignIns(profile).length > 0;

/** Whose address the provider's one is: the sign-in it came with, so another's does not replace it. */
const emailFrom = profile => profile.email_sub ?? (profile.created_via === 'signup' ? linkedSignIns(profile)[0]?.sub : profile.account);

/** May this sign-in say what the account's address is? */
export const ownsEmail = (profile, sub) => !profile.email || emailFrom(profile) === sub;

/** The profile without the address that came with this sign-in. */
export function withoutEmailOf(profile, sub) {
  if (!profile.email || profile.email_source === 'verified' || emailFrom(profile) !== sub) return profile;
  const { email: _e, email_source: _s, email_sub: _f, ...rest } = profile;
  return rest;
}

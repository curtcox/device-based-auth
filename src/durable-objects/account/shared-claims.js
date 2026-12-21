import { assert } from '../../utils/errors.js';

/**
 * The code to store, with the values the person agreed to (api/sign-in-claims.js) turned into claims that say who verified them. An email
 * address or GitHub login must still be the account's own; a name is whatever the person typed.
 */
export async function withSharedClaims(tx, { share, ...code }) {
  if (!share) return code;
  const shared = share.name ? { name: share.name, name_verified: false } : {};
  if (share.email) {
    const profile = await tx.get('profile');
    assert(profile?.email === share.email, 'share_changed', 'Your email address is not the one the page showed any more; load the page again and check it', 409);
    Object.assign(shared, { email: profile.email, email_verified: true, email_verified_by: profile.email_source === 'verified' ? 'devicebasedauth.org' : 'clerk' });
  }
  if (share.github) {
    const mine = [...(await tx.list({ prefix: 'idn:' })).values()];
    const user = mine.find(i => i.provider === 'github' && i.instance === 'github.com' && i.display?.login === share.github);
    assert(user, 'share_changed', 'Your GitHub login is not the one the page showed any more; load the page again and check it', 409);
    shared.github = { id: user.subject, login: user.display.login, verified_by: 'github.com', verified_at: Math.floor((user.refreshed_at ?? user.linked_at) / 1000) };
  }
  return { ...code, shared };
}

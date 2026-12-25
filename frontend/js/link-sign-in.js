/**
 * Let a Google or GitHub sign-in open this account, also one that has an account of its own
 * (^md-link-used-signin): what stays there is shown first, and only the sign-in moves. Used by the
 * Account page and by a browser that just moved here from another account (move-account.js).
 */
import { api } from './api.js';
import { h, money, notice, replace } from './html.js';
import { withHelp } from './help.js';

const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;

/** What opens an account, from the counts the server gives (`ways_in`), as a list of phrases. */
export const opensWith = ways => [ways.sign_ins ? many(ways.sign_ins, 'Google or GitHub sign-in') : null, ways.dashboard_devices ? many(ways.dashboard_devices, 'device signed in to its dashboard', 'devices signed in to its dashboard') : null,
  ways.recovery_codes ? many(ways.recovery_codes, 'recovery code') : null, ways.recovery_gates ? many(ways.recovery_gates, 'passkey or device gate') : null, ways.verified_email ? 'its verified email address' : null].filter(Boolean);

/** The other account, in the words its owner needs to decide: what stays in it and what opens it. */
function otherAccount({ account, balance_microdollars, devices, keys, sites, ways_in }) {
  const opens = opensWith(ways_in);
  const more = sites.count - sites.names.length;
  return h('ul', { id: 'other-account' },
    h('li', {}, 'Its id: ', h('span', { class: 'mono' }, account)),
    h('li', {}, `It keeps: a balance of ${money(balance_microdollars)}, ${many(devices, 'device')}, ${many(keys, 'API key')}`, sites.count ? ` and ${many(sites.count, 'site')} (${sites.names.join(', ')}${more > 0 ? `, and ${more} more` : ''})` : '', '.'),
    h('li', {}, opens.length ? `Without this sign-in it opens with: ${opens.join(', ')}.` : 'Without this sign-in nothing opens it.'));
}

/** Resolves to whether the person wants the sign-in to leave the other account. */
const askToMove = (out, other) => new Promise(answer => {
  const say = yes => () => { replace(out); answer(yes); };
  const move = h('button', { type: 'button', id: 'move-sign-in', onclick: say(true) }, 'Move the sign-in here');
  const keep = h('button', { type: 'button', class: 'secondary', onclick: say(false) }, 'Leave it there');
  replace(out, notice('warn', h('strong', {}, 'That sign-in already opens another account. '), 'It can open this one instead. Accounts are not merged: only the sign-in moves, and everything in the other account stays there.',
    otherAccount(other),
    h('div', { class: 'actions' },
      withHelp(move, 'From then on, signing in with it opens this account, in every browser. Both accounts get a security notice. Unlink it here later and it opens the other account again.'),
      withHelp(keep, 'Changes nothing: the sign-in keeps opening the other account.'))));
  out.scrollIntoView?.({ block: 'nearest' });
});

/** Moving it would lock its owner out of the other account: what to do there first. Null for any other error. */
export function wayInFirst({ code, details }) {
  if (code !== 'other_account_needs_way_in' || !details?.other_account) return null;
  return notice('error', h('span', { id: 'way-in-first' }, h('strong', {}, 'That sign-in is the only way into another account. '), 'Moving it here would lock you out of what that account holds, so nothing was changed.'),
    otherAccount(details.other_account),
    h('p', {}, 'In another browser or a private window, sign in to the dashboard with that Google or GitHub sign-in. There, make the browser a device, save recovery codes or add a passkey. Then add the sign-in here again.'));
}

/**
 * Link a sign-in just made; when it has an account of its own, only once the person agrees.
 * @param {HTMLElement} out where that question goes
 * @param {string} session_token
 * @param {() => Promise<string>} again a newer token of the same sign-in, as one lasts a minute
 * @returns {Promise<boolean>} was it linked?
 */
export async function linkSignIn(out, session_token, again) {
  const send = body => api('/api/v1/account/clerk-link', { method: 'POST', body });
  try { await send({ session_token }); return true; }
  catch (error) {
    if (error.code !== 'clerk_user_has_account' || !error.details?.other_account) throw error;
    if (!await askToMove(out, error.details.other_account)) return false;
    await send({ session_token: await again(), leave: true });
    return true;
  }
}

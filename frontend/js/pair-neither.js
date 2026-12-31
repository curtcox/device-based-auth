/**
 * When two devices cannot let each other in (spec/pairing.md §4.2): neither is in the account that is
 * needed. What else can open that account, starting with what this browser remembers of it.
 */
import { h } from './html.js';
import { signedInAccounts } from './auth.js';
import { accountsHere, waysIn } from './accounts-here.js';
import { signedInHere } from './signed-in-here.js';

const mono = id => h('span', { class: 'mono' }, id);

/** Accounts used in this browser before that it is not signed in to now, and how each was opened. */
function usedBefore() {
  const open = signedInAccounts().map(one => one.account);
  const gone = accountsHere().filter(one => !open.includes(one.account));
  if (!gone.length) return null;
  return h('p', { id: 'pair-used-before' }, 'This browser has used other accounts before: ', gone.map((one, i) => [i ? ', ' : '', mono(one.account), waysIn(one) ? ` (${waysIn(one)})` : '']), '.');
}

/** What opens an account that neither device is in. @param {string} [needed] its id, when it is known */
export function neitherHasIt(needed) {
  return h('div', { class: 'stack', id: 'pair-neither' },
    h('p', {}, 'A device can only be let into an account by one that is in it. If neither of these is in ', needed ? h('strong', { class: 'mono' }, needed) : 'the account you need', ', they cannot help each other. One of these can:'),
    h('ul', {},
      h('li', {}, 'Another device that is in it, such as an old phone, another browser or another browser profile on this computer. Do this with that one instead.'),
      h('li', {}, 'Its Google or GitHub sign-in, if it has one: ', h('a', { href: '/app.html' }, 'sign in on the dashboard'), '.'),
      h('li', {}, 'A recovery code, passkey or device gate of that account: ', h('a', { href: '/recover.html' }, 'recover it'), ' on this device.')),
    usedBefore(),
    h('p', { class: 'small muted' }, 'If the account has none of these, nothing can open it again, and nobody here can either.'));
}

/** What to do about a pairing refused because the two devices are for different accounts, or null for any other error. */
export function whyNot(error) {
  const needed = error?.code === 'account_mismatch' ? error.details?.expected_account : null;
  if (!needed) return null;
  if (signedInAccounts().some(one => one.account === needed && !one.here)) return h('div', { id: 'pair-here-already' }, h('p', {}, 'This browser is signed in to ', mono(needed), ' as well. Use it in this tab, then try again:'), signedInHere({ among: [needed] }));
  return neitherHasIt(needed);
}

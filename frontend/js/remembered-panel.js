/** What pages show of the accounts this browser remembers (accounts-here.js). */
import { h, replace, notice, date } from './html.js';
import { withHelp } from './help.js';
import { accountsHere, forgetAccount, remembersAccounts, setRemembering, waysIn } from './accounts-here.js';

const mono = id => h('span', { class: 'mono' }, id);
const button = (text, id, onclick) => h('button', { type: 'button', class: 'secondary', id, onclick }, text);

/**
 * In the sign-in panel: the account expected because it was used here before, and the ways to say otherwise.
 * @param {{ account: string, sites: object }} known
 * @param {{ site?: string, another: () => void }} options another: sign in to any account
 */
export function expectedHere(known, { site, another }) {
  const ways = waysIn(known);
  const anew = change => () => { change(); another(); };
  return h('div', { class: 'stack', id: 'remembered-account' },
    h('p', {}, known.sites[site] ? `Last time, this browser signed in to ${site} as account ` : 'This browser last used account ', h('strong', {}, mono(known.account)), ways ? ` (${ways})` : null, '. Signing in here opens only that one.'),
    withHelp(button('Use another account', 'use-another-account', another), 'Lets you sign in to any account, or create one. This browser goes on remembering the one above.'),
    h('details', { class: 'more-help' }, h('summary', {}, 'Is this a shared computer?'),
      h('p', {}, 'The list of accounts used here is kept in this browser and sent to no one, but anyone who uses this browser can read it.'),
      withHelp(button('Forget this account', 'forget-account', anew(() => forgetAccount(known.account))), 'Removes it from this browser’s list. The account itself does not change.'),
      withHelp(button('Stop remembering accounts here', 'stop-remembering', anew(() => setRemembering(false))), 'Clears the whole list, and adds nothing to it from now on. You can turn it on again on the Account page.')));
}

/** On the Account page: the list, and whether to keep one. */
export function rememberedSection() {
  const box = h('div', { class: 'stack', id: 'accounts-here' });
  const draw = () => {
    const redraw = change => () => { change(); draw(); };
    if (!remembersAccounts()) {
      replace(box, h('p', {}, 'This browser does not remember accounts.'), withHelp(button('Remember accounts here', 'start-remembering', redraw(() => setRemembering(true))), 'From the next time an account is used here, sign-in pages expect it and say how it signs in.'));
      return;
    }
    const known = accountsHere();
    replace(box,
      h('p', {}, 'Sign-in pages expect the account this browser used last, so you do not open the wrong one by mistake. The list is kept in this browser and sent to no one, but anyone who uses this browser can read it.'),
      known.length ? h('ul', {}, known.map(a => h('li', {}, mono(a.account), waysIn(a) ? ` (${waysIn(a)})` : null, `, last used ${date(a.used)}. `,
        withHelp(h('button', { type: 'button', class: 'secondary small', 'aria-label': `Forget ${a.account}`, onclick: redraw(() => forgetAccount(a.account)) }, 'Forget'), 'Removes it from this list only.')))) : notice('info', 'No account is remembered.'),
      withHelp(button('Stop remembering accounts here', 'stop-remembering', redraw(() => setRemembering(false))), 'Clears the list, and adds nothing to it from now on. Use this on a shared computer.'));
  };
  draw();
  return box;
}

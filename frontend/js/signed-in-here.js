/**
 * The accounts this browser is signed in to (todo/right_account.md `^ra-several`), wherever a page
 * acts for one: which this tab uses, a way to use another, and signing out of just one of them.
 */
import { leaveAccount, signedInAccounts, signOutEverywhere, switchTo } from './auth.js';
import { askingButton } from './confirm-button.js';
import { errorNotice } from './errors.js';
import { h, replace } from './html.js';
import { describe, hint, withHelp } from './help.js';

const mono = id => h('span', { class: 'mono' }, id);

/** What signing out of one account does, by how it is signed in. */
const LEAVES = {
  device: 'revokes this browser’s key for that account. To come back you need another of its devices, a passkey, a recovery code, or its Google or GitHub sign-in if it has one.',
  provider: 'ends its Google or GitHub sign-in in this browser. Sign in again to come back.'
};

/**
 * @param {{ beforeLeaving?: () => void, among?: string[] | null }} [options] beforeLeaving keeps what
 *   was typed, as switching loads the page again; among: the only accounts that can do what the page is for
 * @returns {HTMLElement | null} null when this browser is signed in to nothing
 */
export function signedInHere({ beforeLeaving = () => {}, among } = {}) {
  const accounts = signedInAccounts();
  if (!accounts.length) return null;
  const out = h('div', { role: 'alert' });
  const reload = () => location.reload();
  const useHelp = hint(h('strong', {}, 'Use'), ': this tab acts as that account from then on. Other tabs stay as they are, and nobody is signed out.');
  const leaveHelp = hint(h('strong', {}, 'Sign out'), ': leaves that account only, in every tab of this browser. Where this browser is its device, that key is revoked.');
  const row = one => {
    const may = !one.here && (!among || among.includes(one.account));
    const use = may && h('button', { type: 'button', class: 'secondary small', 'aria-label': `Use ${one.account}`, onclick: async () => { beforeLeaving(); await switchTo(one.account); reload(); } }, 'Use');
    if (use) describe(use, useHelp);
    return h('li', { dataset: { account: one.account } }, mono(one.account), one.device ? ` (this browser is its device “${one.name}”)` : ` (${one.name})`, one.here ? h('strong', {}, ' — used in this tab') : null, ' ', use || null, use ? ' ' : null,
      askingButton('Sign out', `Sign out of ${one.account} here? This ${one.device ? LEAVES.device : LEAVES.provider}`, async () => { beforeLeaving(); await leaveAccount(one.account); reload(); },
        { onError: error => replace(out, errorNotice(error)), describedBy: leaveHelp, confirmLabel: 'Yes, sign out' }));
  };
  const all = accounts.length > 1 ? askingButton('Sign out of all of them', `Sign this browser out of all ${accounts.length} accounts? Where it is a device, its key is revoked.`, () => signOutEverywhere(),
    { onError: error => replace(out, errorNotice(error)), confirmLabel: 'Yes, sign out of all', help: 'Leaves every account above. Use it before someone else gets this computer.' }) : null;
  return h('div', { class: 'stack', id: 'signed-in-here' },
    h('p', {}, accounts.length > 1 ? `This browser is signed in to ${accounts.length} accounts. Anyone who uses it can use them all:` : 'This browser is signed in to:'),
    h('ul', {}, accounts.map(row)), accounts.some(one => !one.here) ? useHelp : null, leaveHelp, all, out);
}

/** The way to an account this browser is not signed in to yet. @param {() => any} go */
export const signInToAnother = go => withHelp(h('button', { type: 'button', class: 'secondary', id: 'sign-in-to-another', onclick: go }, 'Sign in to another account'),
  'Comes back to this page with the ways to sign in. The accounts above stay signed in, and nothing else changes: a request stays open.');

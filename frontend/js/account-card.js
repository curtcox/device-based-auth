/**
 * The account a page is about to act for (^md-show-account), where the decision is made: its id, how
 * this browser is signed in to it, whether it is new or empty, and the way to another one. Someone
 * whose phone opened a second account sees it here, before they approve or sign in with it.
 */
import { api } from './api.js';
import { authMode, expectedAccount, signedInHow, signedInLabel } from './auth.js';
import { h, notice, relative, replace } from './html.js';

/** An account opened this recently may be one the person did not mean to open. */
const NEW_FOR_MS = 86400000;

function how() {
  if (authMode() !== 'clerk') return authMode() === 'device' ? `${signedInLabel()} is one of its devices.` : `${signedInLabel()}.`;
  const { provider } = signedInHow(); const email = signedInLabel();
  return `Signed in with ${provider}${email === 'Signed in' || provider.includes(email) ? '' : ` as ${email}`}.`;
}

/**
 * What to say about an account that may not be the one the person meant, or null.
 * @param {{ created_at?: number, balance_microdollars?: number }} account
 */
export function strayWarning({ created_at, balance_microdollars }, now = Date.now()) {
  const opened = now - created_at < NEW_FOR_MS; const empty = balance_microdollars === 0;
  if (!opened && !empty) return null;
  const what = [opened ? `was opened ${relative(Math.floor(created_at / 1000))}` : null, empty ? 'has no balance' : null].filter(Boolean).join(' and ');
  return `This account ${what}. If you already use another one, this may not be the one you want.`;
}

/**
 * @param {string} acts what the page does with this account, as a sentence
 * @param {() => any} ways how to use another account here, unless the page is for this one only
 */
export function accountCard(acts, ways) {
  const id = h('strong', { class: 'mono', id: 'acting-account' }, '…');
  const stray = h('div', { role: 'status' });
  api('/api/v1/account').then(account => {
    replace(id, account.account);
    const warning = strayWarning(account);
    if (warning) replace(stray, notice('warn', h('span', { id: 'stray-account' }, warning)));
  }).catch(() => api('/api/v1/whoami').then(me => replace(id, me.account), () => replace(id, 'could not be read')));
  return h('section', { class: 'account-card', id: 'account-card', 'aria-label': 'The account you are using' },
    h('p', { class: 'small muted' }, 'You are using account'), h('p', { class: 'account-id' }, id),
    h('p', {}, how(), ' ', acts), stray,
    expectedAccount() ? h('p', { class: 'small' }, 'Only this account can be used here.') : h('details', { id: 'other-ways' }, h('summary', {}, 'Use another account'), h('div', { class: 'stack' }, ways())));
}

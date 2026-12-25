/**
 * The sign-in panel of every page, and what holds a page to the one account it is for
 * (todo/right_account.md `^ra-pages`): a sign-in that opens another account is ended at once, and
 * the page is signed in to nothing until the server has said it is the right one.
 */
import { api } from './api.js';
import { authMode, dropSignIn, expectAccount, expectedAccount, getConfig, providerSignIn, setLocalUser, signedInHow, signOut } from './auth.js';
import { h, copyButton, replace, notice } from './html.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { firstSignIn } from './first-sign-in.js';
import { useAnotherDevice } from './pair-new.js';
import { accountHere, likelyAccount, rememberAccount, waysIn } from './accounts-here.js';
import { expectedHere } from './remembered-panel.js';

/** The sign-in this tab began on this page, and for which account: signing in may leave the page and come back. */
const STARTED = 'dba-sign-in-started';
const STARTED_FOR_MS = 15 * 60000;
/** The account this tab just switched away from: the one it does not expect next. */
const LEFT = 'dba-switched-from';
/** The other account that a sign-in begun here opened before the page came back, for the panel to say. */
let refused = null;
/** Is the expected account only the one used here before? Then the person may choose another. */
let remembered = false;
/** Has the Google or GitHub sign-in in use no account yet? The panel then asks before one is created. */
let unopened = false;

const thisPage = () => location.pathname + location.search;
function noteStart() { try { sessionStorage.setItem(STARTED, JSON.stringify({ at: Date.now(), account: expectedAccount(), page: thisPage() })); } catch { /* private mode: a reload then reads as signed in before */ } }
function forgetStart() { try { sessionStorage.removeItem(STARTED); } catch { /* nothing stored */ } }
/** The account a sign-in begun on this page is for, or null. */
function startedHere() {
  try { const { at, account, page } = JSON.parse(sessionStorage.getItem(STARTED)); return page === thisPage() && Date.now() - at < STARTED_FOR_MS ? account : null; } catch { return null; }
}

/** Remember for the next sign-in panel in this tab which account the person chose to leave. */
async function noteLeaving() {
  const account = await api('/api/v1/whoami').then(me => me.account, error => error.details?.account);
  try { sessionStorage.setItem(LEFT, account ?? ''); } catch { /* private mode: it may be expected again */ }
}
function justLeft() {
  try { const account = sessionStorage.getItem(LEFT); sessionStorage.removeItem(LEFT); return account; } catch { return null; }
}

/** The account this browser is signed in to when it is not the expected one, else null. The server compares them before it opens either. Notes in `unopened` a sign-in that has no account. */
async function otherAccount() {
  unopened = false;
  try { await api('/api/v1/whoami'); return null; }
  catch (error) {
    if (error.code === 'account_mismatch') return error.details.account;
    if (error.code !== 'account_not_opened') throw error;
    unopened = true; return null;
  }
}

/** Nothing to ask the server: signed out, or signed in to whatever account without a doubt that it exists. */
const settled = () => !authMode() || (!expectedAccount() && authMode() !== 'clerk');

/** The account in use here, for the next sign-in to expect. `site`: it signed in to that one. */
export const rememberUse = (account, site) => rememberAccount(account, { ...signedInHow(), site });

/** Expect no account in particular any more. */
function release() { expectAccount(null); remembered = false; }

/**
 * Hold this page to one account; without one, to none in particular, except that a sign-in begun
 * here still has to be the account it was begun for. Call it after initAuth(). An account this browser was signed in to already stays signed in; a sign-in begun on this page
 * that came back with another account is ended. A Google or GitHub sign-in without an account counts
 * as signed out: renderSignIn asks what to do with it.
 * @param {string|null} account
 * @returns {Promise<{ mode: string|null, other: string|null }>} mode: how it is signed in to that
 *   account, null when it is not; other: the different account it is signed in to
 */
export async function holdTo(account) {
  const begun = startedHere();
  expectAccount(account ?? begun);
  remembered = !account && begun !== null;
  if (settled()) return { mode: authMode(), other: null };
  let other;
  try { other = await otherAccount(); }
  catch (error) { if (error.status === 401) return { mode: null, other: null }; throw error; }
  if (other && authMode() !== 'device' && begun === expectedAccount()) { await dropSignIn(); refused = other; other = null; }
  forgetStart();
  if (remembered && !refused) { release(); other = null; }
  return { mode: other || refused || unopened ? null : authMode(), other };
}

/**
 * How to come back to this page as another account. Signing out ends a password or provider
 * sign-in; for a browser that is one of the account's devices it would revoke the device, so there
 * the link goes to another window instead.
 * @param {() => void} [beforeLeaving] keeps what was typed
 * @param {string} [site] the site signing in: it knows only the window it started in, so the link is no use elsewhere
 */
export function switchAccount(beforeLeaving = () => {}, site) {
  if (site && authMode() === 'device') return h('p', {}, `This browser is a device of that account, so signing out here would revoke it. Open ${site} in a private window or another browser instead, and sign in there with the account you want.`);
  return authMode() === 'device'
    ? [h('p', {}, 'This browser is a device of that account, so signing out here would revoke it. Open this page in a private window or another browser instead, and sign in to the account it needs there.'),
      h('p', {}, 'Is this browser in the wrong account for good? ', h('a', { href: '/pair.html#move', target: '_blank', rel: 'noopener' }, 'Move it to the account of another device'), ', then reload this page.'),
      withHelp(copyButton('Copy this page’s link', () => location.href), 'Copies the address of this page. Opening it does nothing by itself: it still needs the right account.')]
    : withHelp(h('button', { type: 'button', class: 'secondary', onclick: async () => { beforeLeaving(); await noteLeaving(); return signOut(); } }, 'Switch account'),
      'Signs this browser out and comes back to this page, so you can sign in to the account it needs. Nothing else changes: a request stays open.');
}

/**
 * For a page held to one account while the browser is signed in to another.
 * @param {string} current the account it is signed in to
 * @param {{ title?: string, only?: string }} [words] only: what just the expected account can do; site: the one signing in
 */
export function otherAccountPanel(current, { title = 'Use the account this request names', only = 'can approve it', site } = {}) {
  return h('section', { class: 'panel', id: 'other-account-signed-in' }, h('h2', {}, title),
    h('p', {}, 'Only account ', h('strong', { class: 'mono' }, expectedAccount()), ` ${only}, and this browser is signed in to `, h('span', { class: 'mono' }, current), '.'),
    switchAccount(undefined, site));
}

/** What the panel says after a sign-in opened another account than the page is for. */
const refusal = other => notice('warn', h('p', { id: 'sign-in-refused' }, h('strong', {}, 'That is a different account. '),
  'It was ', h('span', { class: 'mono' }, other), remembered ? ', and this browser used ' : ', and this page is only for ', h('strong', { class: 'mono' }, expectedAccount()), remembered ? ' before' : null, '. You are signed out again, and nothing was created or changed. ',
  remembered ? 'If you meant the other one, choose “Use another account” first.' : 'Try another way in below.'));

/** What this browser knows of the account the panel is for. */
function knownHere({ site, another }) {
  const known = expectedAccount() && accountHere(expectedAccount());
  if (!known) return null;
  if (remembered) return expectedHere(known, { site, another });
  return waysIn(known) ? h('p', { id: 'known-account' }, `This browser has used that account before (${waysIn(known)}).`) : null;
}

/** The panel's opening words. */
function panelIntro(intro, local) {
  if (!intro) return null;
  return pageIntro({
    what: intro,
    why: local
      ? 'This is a local development server: pick an account name to act as that account. Nothing here touches real money.'
      : 'Sign in to reach your account. A browser you made into one of your devices signs in by itself and never shows this.',
    more: [
      'There are several ways in. A browser that holds one of your dashboard device credentials signs in by itself. A new one joins the account of a device you already have when you point one at the other\'s screen. An account with a Google or GitHub sign-in uses that. An account that has lost every device gets back in on the recovery page, with a recovery code, a passkey or another device, or its verified email address.',
      h('p', {}, 'How accounts, devices and recovery fit together: ', h('a', { href: '/docs/accounts.html' }, 'Accounts'), '.')
    ]
  });
}

/** Ways in that leave this page. Making a new account is no way into the one a page is for. */
function alternatives() {
  return h('p', { class: 'muted small', id: 'sign-in-alternatives' },
    expectedAccount() ? null : ['New here? Sign in with Google or GitHub to create an account, or ', h('a', { href: '/signup.html' }, 'create one with only this browser'), ' and a card. '],
    'Lost your devices? ', h('a', { href: '/recover.html' }, 'Recover your account'), '.');
}

/** Local development: an account is a name. */
function localForm(arrived) {
  const name = h('input', { name: 'user', value: 'developer', required: true, pattern: '[a-zA-Z0-9_\\-]{1,128}', autocomplete: 'username' });
  const use = h('button', { type: 'submit' }, 'Use local account');
  const form = h('form', { class: 'stack', id: 'local-sign-in' },
    labeled('Local account name', name, 'Any name of 1–128 letters, digits, "-" or "_". Each name is its own account on this server; type the same name again to come back to it.'),
    withHelp(use, 'Signs this browser in as that account, with no password. The name is kept in this browser until you sign out.'),
    h('p', { class: 'muted small' }, 'Local development mode: accounts are names, and credit comes from the free development deposit.'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (expectedAccount()) noteStart();
    try { setLocalUser(name.value.trim()); } catch (error) { form.append(errorNotice(error)); return; }
    arrived();
  });
  return form;
}

/** Google or GitHub, through Clerk. */
async function providerButton(arrived) {
  const account = expectedAccount();
  const open = await providerSignIn(arrived);
  const button = h('button', { type: 'button', onclick: () => { if (account) noteStart(); open(); } }, 'Sign in with Google or GitHub');
  return [withHelp(button, `Opens the sign-in window, run for us by Clerk, and brings you back to this page. ${account
    ? `If it opens another account than ${account}, or none, you are signed out again and no account is created. Use this only if that account has a Google or GitHub sign-in.`
    : 'If that sign-in has no account yet, you are asked before one is created. An account you have already opens with it once you add the sign-in on its Account page.'}`),
  h('p', { class: 'muted small' }, 'After your first sign-in you can make this browser a device and sign in with it instead.')];
}

/**
 * Render a sign-in panel into a container. Calls onSignedIn once signed in, to the account the
 * page is for when it is for one (holdTo).
 * @param {HTMLElement} container
 * @param {{ title?: string, intro?: string, onSignedIn: () => void, site?: string, hint?: string, among?: string[] }} options
 *   site: the one being signed in to; hint: the account it suggests; among: the only accounts that
 *   can do what the page is for
 */
export async function renderSignIn(container, options) {
  if (!expectedAccount() && !unopened) {
    const likely = likelyAccount({ ...options, except: justLeft() });
    if (likely) { expectAccount(likely.account); remembered = true; }
  }
  return drawSignIn(container, options);
}

async function drawSignIn(container, options) {
  const { title = 'Sign in', intro = '', onSignedIn, site } = options;
  const config = await getConfig();
  const another = () => { refused = null; release(); return drawSignIn(container, options); };
  if (unopened) {
    replace(container, firstSignIn({ onSignedIn, known: likelyAccount(options), another: async () => { unopened = false; await dropSignIn(); return another(); } }));
    return;
  }
  const said = h('div', { role: 'alert' }, refused ? refusal(refused) : null);
  const arrived = async () => {
    replace(said);
    if (settled()) return onSignedIn();
    try {
      const other = await otherAccount();
      if (unopened) return drawSignIn(container, options);
      if (!other) { forgetStart(); if (remembered) release(); return onSignedIn(); }
      await dropSignIn(); replace(said, refusal(other));
    } catch (error) { replace(said, errorNotice(error)); await dropSignIn(); }
    forgetStart();
  };
  const panel = h('section', { class: 'panel sign-in' }, h('h2', {}, title), said, panelIntro(intro, config.local), knownHere({ site, another }), useAnotherDevice({ onSignedIn: arrived }));
  replace(container, panel, alternatives());
  if (config.local) { panel.append(localForm(arrived)); return; }
  if (!config.clerk_publishable_key) { panel.append(notice('warn', 'Sign-in is being configured. Please check back soon.')); return; }
  try { panel.append(...await providerButton(arrived)); } catch (error) { panel.append(errorNotice(error)); }
}

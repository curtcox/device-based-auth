/**
 * The sign-in panel of every page, and what holds a page to the one account it is for
 * (todo/right_account.md `^ra-pages`): a sign-in that opens another account is ended at once, and
 * the page is signed in to nothing until the server has said it is the right one.
 */
import { api } from './api.js';
import { actAs, actingAccount, authMode, dropSignIn, expectAccount, expectedAccount, getConfig, keepSignIn, noteOther, providerSignIn, replacedAccount, setLocalUser, signedInAccounts, signedInHow, switchTo, useProvider } from './auth.js';
import { h, replace, notice } from './html.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { firstSignIn } from './first-sign-in.js';
import { useAnotherDevice } from './pair-new.js';
import { accountHere, likelyAccount, rememberAccount, waysIn } from './accounts-here.js';
import { expectedHere } from './remembered-panel.js';
import { signedInHere, signInToAnother } from './signed-in-here.js';
import { setTabAccount, tabAccount } from './tab-account.js';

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
/** The sign-in begun on this page, if one was: { account }, which is null when it was for no account in particular. */
function startedHere() {
  try { const { at, account, page } = JSON.parse(sessionStorage.getItem(STARTED)); return page === thisPage() && Date.now() - at < STARTED_FOR_MS ? { account: account ?? null } : null; } catch { return null; }
}

function justLeft() {
  try { const account = sessionStorage.getItem(LEFT); sessionStorage.removeItem(LEFT); return account; } catch { return null; }
}

/** The account the sign-in in use opens when it is not the one this page is for, else null: then this tab acts as it. The server compares them before it opens either. Notes in `unopened` a sign-in that has no account. */
async function otherAccount() {
  unopened = false;
  try { actAs((await api('/api/v1/whoami')).account); return null; }
  catch (error) {
    if (error.code === 'account_mismatch') return error.details.account;
    if (error.code !== 'account_not_opened') throw error;
    unopened = true; return null;
  }
}

/** Nothing to ask the server: signed out, or for no account in particular and known which one it is. A Google or GitHub sign-in may have been changed by another tab. */
const settled = () => !authMode() || (!expectedAccount() && authMode() !== 'clerk' && actingAccount() !== null);

/** The account in use here, for the next sign-in to expect. `site`: it signed in to that one. */
export const rememberUse = (account, site) => rememberAccount(account, { ...signedInHow(), site });

/** Expect no account in particular any more. */
function release() { expectAccount(null); remembered = false; }

/**
 * The sign-in in use does not open the account this tab wants. End it when it was begun here for
 * that; anything else stays signed in, and this tab goes back to the account it had.
 * @param {{ other: string|null, before: string|null, arrived: boolean, goBack: () => void }} found other: the
 *   account it opens; before: the one this tab acted as; arrived: was it begun on this page
 */
async function notThisOne({ other, before, arrived, goBack }) {
  const back = () => {
    const still = signedInAccounts().some(one => one.account === before);
    if (still) goBack();
    return { mode: null, other: still ? before : null };
  };
  if (unopened) {
    // A sign-in without an account is asked about only by who began it, or who has no other here.
    if (arrived || !before) return { mode: null, other: null };
    unopened = false;
    return back();
  }
  if (other && arrived && authMode() !== 'device') { await dropSignIn(); refused = other; return back(); }
  if (other) noteOther(other);
  const expected = expectedAccount();
  if (!other) return before === expected || !expected ? { mode: null, other: null } : back();
  if (before && expected && before !== expected) return back();
  // Another tab changed the sign-in this tab was using: hold out for the account it was.
  if (!expected) { expectAccount(before); remembered = true; return { mode: null, other: null }; }
  return { mode: null, other };
}

/**
 * Hold this page to one account; without one, to none in particular, except that a sign-in begun
 * here still has to be the account it was begun for. Call it after initAuth(). When this browser is
 * signed in to the account already, this tab acts as it from then on. Other accounts stay signed in;
 * only a sign-in begun on this page that came back with another account is ended. A Google or GitHub
 * sign-in without an account counts as signed out: renderSignIn asks what to do with it.
 * @param {string|null} account
 * @returns {Promise<{ mode: string|null, other: string|null }>} mode: how it is signed in to that
 *   account, null when it is not; other: the different account this tab acts as
 */
export async function holdTo(account) {
  const begun = startedHere();
  expectAccount(account ?? begun?.account);
  remembered = !account && !!begun?.account;
  const expected = expectedAccount(); const before = actingAccount(); const goBack = keepSignIn();
  const arrived = !!begun && begun.account === expected;
  // Any sign-in here that may be the one: the account's own, else whatever Google or GitHub opens.
  if (arrived || (expected && before !== expected)) await switchTo(expected) || await useProvider().catch(() => false);
  if (settled()) { if (authMode()) forgetStart(); return { mode: authMode(), other: null }; }
  let other = null;
  try { other = await otherAccount(); }
  catch (error) { if (error.status === 401) return notThisOne({ other, before, arrived, goBack }); throw error; }
  forgetStart();
  if (other || unopened) return notThisOne({ other, before, arrived, goBack });
  if (remembered) release();
  return { mode: authMode(), other: null };
}

/**
 * The ways to use another account on this page: those this browser is signed in to, and signing in
 * to one more. None of them signs anybody out.
 * @param {() => void} [beforeLeaving] keeps what was typed
 * @param {{ among?: string[] | null }} [options] among: the only accounts that can do what the page is for
 */
export function switchAccount(beforeLeaving = () => {}, { among } = {}) {
  return [signedInHere({ beforeLeaving, among }), signInToAnother(() => {
    beforeLeaving();
    try { sessionStorage.setItem(LEFT, actingAccount() ?? ''); } catch { /* private mode: it may be expected again */ }
    setTabAccount('');
    location.reload();
  })];
}

/** For a page held to one account this browser is not signed in to: who can do it, and that nobody is signed out. */
const staysSignedIn = (only, current) => h('p', { id: 'other-account-signed-in' }, 'Only account ', h('strong', { class: 'mono' }, expectedAccount()), ` ${only}, and this browser is signed in to `, h('span', { class: 'mono' }, current), '. Sign in to the other one here as well: ', h('span', { class: 'mono' }, current), ' stays signed in.');

/** What the panel says after a sign-in opened another account than the page is for. */
const refusal = other => notice('warn', h('p', { id: 'sign-in-refused' }, h('strong', {}, 'That is a different account. '),
  'It was ', h('span', { class: 'mono' }, other), remembered ? ', and this browser used ' : ', and this page is only for ', h('strong', { class: 'mono' }, expectedAccount()), remembered ? ' before' : null, '. You are signed out again, and nothing was created or changed. ',
  remembered ? 'If you meant the other one, choose “Use another account” first.' : 'Try another way in below.'));

/** What a Google, GitHub or local sign-in costs here: there is one at a time, so it ends the one of another account. */
function replaces() {
  const now = replacedAccount();
  return now && now.account !== expectedAccount() ? h('span', { class: 'replaces-sign-in' }, ' This browser holds one such sign-in at a time, so it signs you out of ', h('span', { class: 'mono' }, now.account), ' here. To keep both, first make this browser a device of that one on its ', h('a', { href: '/app.html', target: '_blank', rel: 'noopener' }, 'dashboard'), ', or use another device instead.') : null;
}

/** What this browser knows of the account the panel is for. */
function knownHere({ site, another }) {
  if (!expectedAccount()) return null;
  const known = accountHere(expectedAccount());
  if (remembered) return expectedHere(known ?? { account: expectedAccount(), sites: {} }, { site, another });
  if (!known) return null;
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
    withHelp(use, ['Signs this browser in as that account, with no password. The name is kept in this browser until you sign out.', replaces()]),
    h('p', { class: 'muted small' }, 'Local development mode: accounts are names, and credit comes from the free development deposit.'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    noteStart();
    try { setLocalUser(name.value.trim()); } catch (error) { form.append(errorNotice(error)); return; }
    arrived();
  });
  return form;
}

/** Google or GitHub, through Clerk. */
async function providerButton(arrived) {
  const account = expectedAccount();
  const open = await providerSignIn(arrived);
  const button = h('button', { type: 'button', onclick: () => { noteStart(); open(); } }, 'Sign in with Google or GitHub');
  return [withHelp(button, [`Opens the sign-in window, run for us by Clerk, and brings you back to this page. ${account
    ? `If it opens another account than ${account}, or none, you are signed out again and no account is created. Use this only if that account has a Google or GitHub sign-in.`
    : 'If that sign-in has no account yet, you are asked before one is created. An account you have already opens with it once you add the sign-in on its Account page.'}`, replaces()]),
  h('p', { class: 'muted small' }, 'After your first sign-in you can make this browser a device and sign in with it instead.')];
}

/**
 * Render a sign-in panel into a container. Calls onSignedIn once signed in, to the account the
 * page is for when it is for one (holdTo).
 * @param {HTMLElement} container
 * @param {{ title?: string, intro?: string, onSignedIn: () => void, site?: string, hint?: string, among?: string[], other?: string | null, only?: string }} options
 *   site: the one being signed in to; hint: the account it suggests; among: the only accounts that
 *   can do what the page is for; other: the account this tab acts as, which is not the one the page
 *   is for; only: what just that one can do
 */
export async function renderSignIn(container, options) {
  if (!expectedAccount() && !unopened) {
    // This tab's own account first: its sign-in ended, and it must not slip into another.
    const mine = tabAccount();
    const likely = (mine && (!options.among || options.among.includes(mine)) && mine) || likelyAccount({ ...options, except: justLeft() })?.account;
    if (likely) { expectAccount(likely); remembered = true; }
  }
  return drawSignIn(container, options);
}

async function drawSignIn(container, options) {
  const { title = 'Sign in', intro = '', onSignedIn, site, other: current, only = 'can approve it', among } = options;
  const config = await getConfig();
  const another = () => { refused = null; release(); return drawSignIn(container, options); };
  if (unopened) {
    replace(container, firstSignIn({ onSignedIn, known: likelyAccount(options), another: async () => { unopened = false; await dropSignIn(); return another(); } }));
    return;
  }
  const said = h('div', { role: 'alert' }, refused ? refusal(refused) : null);
  const arrived = async () => {
    replace(said);
    try {
      if (settled()) { forgetStart(); return onSignedIn(); }
      const other = await otherAccount();
      if (unopened) return drawSignIn(container, options);
      if (!other) { forgetStart(); if (remembered) release(); return onSignedIn(); }
      await dropSignIn(); replace(said, refusal(other));
    } catch (error) { replace(said, errorNotice(error)); await dropSignIn(); }
    forgetStart();
  };
  const panel = h('section', { class: 'panel sign-in' }, h('h2', {}, title), said, panelIntro(intro, config.local), current ? staysSignedIn(only, current) : null, knownHere({ site, another }),
    current || (expectedAccount() && !remembered) ? null : signedInHere({ among }), useAnotherDevice({ onSignedIn: arrived }));
  replace(container, panel, alternatives());
  if (config.local) { panel.append(localForm(arrived)); return; }
  if (!config.clerk_publishable_key) { panel.append(notice('warn', 'Sign-in is being configured. Please check back soon.')); return; }
  try { panel.append(...await providerButton(arrived)); } catch (error) { panel.append(errorNotice(error)); }
}

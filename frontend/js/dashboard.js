/**
 * The dashboard's shell, shared by every page module: account state, flash messages, error boxes,
 * confirmation and busy helpers, the account strip and the hash router. app.js registers the
 * pages (setViews) instead of this module importing them, so page modules can import the shell
 * without an import cycle.
 */
import { api } from './api.js';
import { actingAccount, signOut, reauthenticate, authMode, signedInAccounts, signedInLabel, enrollDashboardDevice, currentDevice } from './auth.js';
import { h, $, replace, usd, money, num, badge, date, notice } from './html.js';
import { splitAccount } from './link-account.js';
import { splitPrefill, applyPrefill } from './dashboard-prefill.js';
import { hint, describe, buttonHelp, withHelp } from './help.js';
import { firstPasskeyWarning } from './first-passkey.js';
import { errorNotice, errorDocsLink, signInAgain } from './errors.js';
import { deviceName } from './device-name.js';
import { askingButton } from './confirm-button.js';
import { signedInHere } from './signed-in-here.js';

/**
 * State shared across pages. One object rather than exported `let`s, because a module cannot
 * assign to a binding it imported: config is set at boot, accountInfo by the strip and by pages
 * that reload it, pollTimer by whichever page polls (render clears it on every navigation).
 */
export const state = { config: null, accountInfo: null, pollTimer: null };
/** The element every page renders into. */
export const view = $('#view');
/** Short alias for putting untrusted ids into URL paths. */
export const enc = encodeURIComponent;

let renderToken = 0;
let views = {};
let lockView = null; let netLockView = null;

/**
 * Register the pages, keyed by the first #hash segment, and the page shown while the dashboard's
 * sign-in gate holds the session.
 * @param {Record<string, (arg: string, current: () => boolean) => Promise<any>>} pages
 * @param {(current: () => boolean) => Promise<any>} locked
 */
export function setViews(pages, locked, netLocked) { views = pages; lockView = locked; netLockView = netLocked; }

// ---------------------------------------------------------------------------------------------
// Flash messages, errors and form helpers

/**
 * Show what an action answered in `el`, and bring it into view: the place for messages is often
 * far from the button that was pressed, and an answer off screen looks like none. Not for what a
 * page shows by itself (loading, polling), which must not move it.
 */
export function reveal(el, ...children) { replace(el, ...children); el.scrollIntoView?.({ block: 'nearest' }); return el; }
/** Show a message above the current section until the next navigation. */
export function flash(kind, ...children) { reveal($('#flash'), notice(kind, ...children)); }
/** Show an API error above the current section, with errorBox's way forward. */
export function flashError(error, retry) { reveal($('#flash'), errorBox(error, { retry })); }
let arriving = null;
/** Go to another page of the dashboard and say there what was done (a message shown before leaving would be cleared). */
export function goTo(page, text) { arriving = text; location.hash = page; }
/** On navigation: remove the message about the page left, and show the one for the page gone to. */
export function clearFlash() {
  replace($('#flash'));
  if (arriving) flash('success', arriving);
  arriving = null;
}

/**
 * Render an API error, with a way forward for the common cases.
 * @param {Error & {status?: number, code?: string, details?: any}} error
 * @param {{ retry?: () => void }} [options] retry repeats the refused operation once the owner has
 *   confirmed it is them (reverification_required on a device-signed dashboard)
 */
export function errorBox(error, { retry } = {}) {
  if (error.status === 402) {
    const needed = error.details?.needed_microdollars;
    return notice('error', h('strong', {}, 'Insufficient balance. '), needed ? `This needs ${money(needed)} more. ` : '', h('a', { href: '#account' }, 'Add credit on the Account page'), '.');
  }
  if (error.code === 'reverification_required') {
    // A browser session signs in again; this browser's own device asks one of the owner's gates.
    const why = hint('This change is sensitive, so the dashboard asks for a recent sign-in first. Nothing was changed; it is tried again once you confirm.');
    const box = notice('warn', h('strong', {}, 'Please confirm it is you. '), 'This change needs a sign-in or confirmation from the last 10 minutes (', errorDocsLink(error), '). ',
      authMode() === 'clerk' ? describe(h('button', { type: 'button', class: 'link', onclick: () => reauthenticate() }, 'Sign in again'), why)
        : authMode() === 'device' ? describe(h('button', { type: 'button', class: 'link', onclick: async () => { const { reverifyPanel } = await import('./dashboard-reverify.js'); replace(box, await reverifyPanel({ retry })); } }, 'Confirm it is you'), why) : null,
      h('br'), why);
    return box;
  }
  if (error.code === 'account_mismatch' && error.details?.expected_account === actingAccount()) {
    return notice('warn', h('strong', {}, 'This browser’s sign-in was changed in another tab. '), 'This tab was using ', h('span', { class: 'mono' }, actingAccount()), ', and nothing was done as the other account. ', h('a', { href: '#', onclick: event => { event.preventDefault(); location.reload(); } }, 'Load this page again'), ' to choose.');
  }
  if (error.status === 401) {
    return notice('error', `${error.message}. `, signInAgain());
  }
  return errorNotice(error);
}

/** A button that asks again (confirm-button.js); a failure shows above the current section, and can be tried again. */
export const confirmButton = (label, question, onConfirm, options) => askingButton(label, question, onConfirm, { ...options, onError: error => flashError(error, () => onConfirm().catch(e => flashError(e))) });

/** Disable a form's buttons while an async submit runs. */
export async function busy(form, fn) {
  const buttons = [...form.querySelectorAll('button')];
  buttons.forEach(b => { b.disabled = true; });
  try { return await fn(); } finally { buttons.forEach(b => { b.disabled = false; }); }
}

/** Submit `form` with `send`, showing a refusal in `result`; a change that needed confirming is sent again after. */
export function onSubmit(form, result, send) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    replace(result);
    busy(form, async () => { try { await send(); } catch (error) { reveal(result, errorBox(error, { retry: () => form.requestSubmit() })); } });
  });
  return [result, form];
}

/** After a change that shows on the whole page: draw it again and say what happened. */
export const done = async text => { await refreshStrip(); await render(); flash('success', text); };

// ---------------------------------------------------------------------------------------------
// The account strip and routing

/** What the owner sees on every dashboard page while another account asks for one of its sites. */
function takeoverWarning({ audience, to, due_at, allowed_at }) {
  const path = `/api/v1/audience-takeovers/${enc(audience)}`;
  const refuseHelp = hint(`Refuse if you still run ${audience} or do not know who asks. The site stays yours, and nobody can ask for it again for 7 days.`);
  const handHelp = hint('Hand it over only if you know that this account is meant to have the site. It does not have to wait any longer, and you cannot take the site back yourself.');
  return notice('warn', h('span', { class: 'takeover-warning', dataset: { audience } },
    h('strong', {}, `Another account asks to take over ${audience}. `), 'The account ', h('code', {}, to), ' proved that it runs the domain. ',
    allowed_at ? 'You agreed, so it can take the site at any time.' : `From ${date(due_at)} it can take the site.`,
    ` Every credential your account issued for ${audience} is then revoked. If you gave the domain away, do nothing.`),
  h('div', { class: 'actions' },
    confirmButton('Refuse', `Keep ${audience} in this account?`, async () => { await api(path, { method: 'DELETE' }); await done(`Refused: ${audience} stays in this account.`); }, { describedBy: refuseHelp }),
    allowed_at ? null : confirmButton('Hand it over now', `Let ${to} have ${audience} at once?`, async () => { await api(`${path}/allow`, { method: 'POST' }); await done(`${to} can now take ${audience}.`); }, { describedBy: handHelp })),
  refuseHelp, allowed_at ? null : handHelp);
}

/** Reload the account and redraw the strip above every page (balance, signed-in identity). */
export async function refreshStrip() {
  const strip = $('#account-strip');
  try { state.accountInfo = await api('/api/v1/account'); } catch (error) {
    state.accountInfo = null;
    const locked = (title, help) => {
      const out = h('button', { type: 'button', class: 'secondary small', onclick: () => signOut() }, 'Sign out');
      replace(strip, h('strong', {}, title), h('span', { class: 'spacer' }), withHelp(out, help));
    };
    if (error.code === 'dashboard_net_not_allowed') locked('Not from an allowed network', 'Signs this browser out. Nothing on your account changes. Sign in again from an allowed network, or with a recovery code.');
    else if (error.code === 'sign_in_gate_required') locked('Waiting for your sign-in gate', 'Signs this browser out instead of waiting for your gate to approve. Nothing on your account changes.');
    else replace(strip, errorBox(error));
    strip.hidden = false; return;
  }
  const device = currentDevice();
  const useDevice = h('button', { type: 'button', class: 'secondary small', id: 'use-device' }, 'Use this browser as a device for the dashboard');
  useDevice.addEventListener('click', () => enrollThisBrowser(useDevice));
  const out = h('button', { type: 'button', class: 'secondary small', id: 'sign-out', onclick: () => signOut() }, device ? 'Sign out (revokes this browser)' : 'Sign out');
  replace(strip,
    h('strong', { id: 'balance' }, `Balance ${usd(state.accountInfo.balance_microdollars)}`),
    h('span', { class: 'muted small' }, `${num(state.accountInfo.balance_microdollars)} µ$`),
    h('span', { class: 'small', id: 'signed-in-as' }, signedInLabel()), h('span', { class: 'small mono', id: 'strip-account' }, state.accountInfo.account),
    h('span', { class: 'spacer' }),
    device ? badge('active', 'Signed in with this device') : useDevice,
    h('a', { href: '#account', class: 'small' }, 'Add credit'),
    out,
    h('details', { class: 'strip-help small' }, h('summary', {}, 'What is this?'),
      h('p', {}, 'Your balance is prepaid credit (1 µ$ is a millionth of a dollar). Issuing, renewing and checking credentials draw on it; prices are on the ', h('a', { href: '/pricing.html' }, 'pricing page'), '.'),
      buttonHelp([
        device ? null : [useDevice, 'Makes this browser one of your devices, with a key that never leaves it, and signs every dashboard request with it instead of your sign-in session. Use it to stop depending on a sign-in provider. You approve it in a new window, and it appears on the Devices page.'],
        [out, device
          ? 'Ends this session and revokes this browser\'s device credential, so this browser can no longer act for you. You need another device, a passkey or a recovery code to sign in again.'
          : 'Ends this session in this browser. Nothing on your account changes.']
      ])));
  const accounts = signedInAccounts();
  if (accounts.length > 1) strip.append(h('details', { class: 'strip-help small', id: 'accounts-signed-in' }, h('summary', {}, `${accounts.length} accounts are signed in here`), signedInHere()));
  const wait = state.accountInfo.first_passkey;
  if (wait) strip.append(h('div', { class: 'strip-help' }, firstPasskeyWarning(wait, { confirmButton, onCancelled: async () => { flash('success', 'Cancelled: that passkey will not start.'); await refreshStrip(); await render(); } })));
  for (const takeover of state.accountInfo.audience_takeovers ?? []) strip.append(h('div', { class: 'strip-help' }, takeoverWarning(takeover)));
  strip.hidden = false;
}

/** Stage B dogfooding: enroll this browser for dba:session and use it for every call. */
async function enrollThisBrowser(button) {
  button.disabled = true;
  flash('info', 'Approve this browser in the window that just opened. You can rename it there.');
  try {
    const dba = await enrollDashboardDevice(deviceName());
    flash('success', `This browser is now a device (${dba.payload.cid}). The dashboard signs every request with its own key; revoking it signs this browser out.`);
    await refreshStrip(); await render();
  } catch (error) {
    if (error.code === 'popup_blocked') flash('error', 'The approval window was blocked. Allow pop-ups for this site and try again.'); else flashError(error);
    button.disabled = false;
  }
}

// A docs example's form values (dashboard-prefill.js), applied once to the next page rendered.
let pendingPrefill = null;

function route() {
  const original = location.hash.slice(1);
  // The page is held to the account a link names before this runs (app.js).
  const { route: raw, prefill } = splitPrefill(splitAccount(original).route);
  if (raw !== original) {
    pendingPrefill = prefill;
    // Drop the values from the address bar, so a reload or a copied link does not carry them.
    history.replaceState(null, '', `${location.pathname}${location.search}#${raw}`);
  }
  const [name, ...rest] = (raw || 'credentials').split('/');
  return { name, arg: decodeURIComponent(rest.join('/')) };
}

/** Addresses that notices, docs and the Google add-on open for one section of a page, whose heading has that id. */
const SECTIONS = Object.freeze({ identities: 'account', issuers: 'account', billing: 'account', clients: 'keys' });

function markNav(name) {
  for (const link of document.querySelectorAll('#app-nav a')) {
    if (link.hash === `#${name}`) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
  }
}

/** Render the page the #hash names; a slower earlier render that finishes late is discarded. */
export async function render() {
  clearInterval(state.pollTimer); state.pollTimer = null;
  const token = ++renderToken;
  const { name: asked, arg } = route();
  const name = SECTIONS[asked] ?? asked;
  const show = views[name] ? name : 'credentials';
  markNav(show === 'credential' ? 'credentials' : show);
  view.setAttribute('aria-busy', 'true');
  try {
    const content = await views[show](arg, () => token === renderToken);
    if (token === renderToken) {
      replace(view, content);
      if (pendingPrefill) { applyPrefill(view, pendingPrefill); pendingPrefill = null; }
      if (name !== asked) document.getElementById(asked)?.scrollIntoView?.();
    }
  } catch (error) {
    if (token === renderToken && error.code === 'sign_in_gate_required') replace(view, await lockView(() => token === renderToken));
    else if (token === renderToken && error.code === 'dashboard_net_not_allowed') replace(view, netLockView(error));
    else if (token === renderToken) replace(view, h('h1', {}, 'Something went wrong'), errorBox(error));
  } finally { if (token === renderToken) view.removeAttribute('aria-busy'); }
}

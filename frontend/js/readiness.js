/**
 * Say what a decision needs before asking for it (^approve-readiness). The approval page, the
 * consent page and the Account page show the same steps for confirming it is you, for an account
 * with a Google or GitHub sign-in and for one that uses DBA alone. The server still checks every
 * decision; when this cannot be worked out, the page offers the decision as it always did.
 */
import { authMode, reauthenticate } from './auth.js';
import { h, replace, date, notice, copyButton } from './html.js';
import { withHelp, hint, describe } from './help.js';
import { reverifyPanel, noGateHelp } from './dashboard-reverify.js';
import { signInToConfirm, resumeSignIn, CONFIRMED_EVENT } from './confirm-sign-in.js';

const KINDS = { webauthn: 'passkey or security key', totp: 'authenticator app', 'dba-device': 'another of your devices' };
const FIRST_PASSKEY_MS = 72 * 3600 * 1000;
const time = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const gateNames = gates => gates.map(g => `“${g.label}” (${KINDS[g.kind] || g.kind})`).join(' or ');

/** A button that copies this page's link, for opening it in another window. */
const copyLink = () => withHelp(copyButton('Copy this page’s link', () => location.href), 'Copies the address of this page with the request in it, to open in a private window or another browser.');

/**
 * Keep a set of steps up to date: when the window comes back to the front (the owner may have
 * finished a step in another tab), when a confirmation runs out, and on request. Steps are only
 * drawn again when they changed, so a half-typed code stays.
 * @param {HTMLElement} box where the steps go
 * @param {{ load: () => Promise<any>, draw: (state: any, refresh: () => Promise<void>) => any, onReady: (ready: boolean) => void }} options
 *   load reads { ready, confirmation, … }; draw returns the nodes to show
 * @returns {{ refresh: () => Promise<void>, stop: () => void }}
 */
export function watchReadiness(box, { load, draw, onReady }) {
  let turn = 0; let shown = null; let timer = null; let stopped = false;
  const refresh = async () => {
    const mine = ++turn;
    let state;
    try { state = await load(); } catch (error) { console.warn('dba: what this needs could not be read', error); state = null; }
    if (mine !== turn || stopped) return;
    const key = JSON.stringify(state && { ...state, balance_microdollars: 0 });
    if (key !== shown) { shown = key; replace(box, state ? draw(state, refresh) : null); }
    onReady(state ? state.ready : true);
    clearTimeout(timer);
    const until = state?.confirmation?.confirmed_until;
    if (until) timer = setTimeout(refresh, Math.max(1000, until - Date.now() + 500));
  };
  const back = () => { if (document.visibilityState === 'visible') refresh(); };
  window.addEventListener('focus', back);
  window.addEventListener(CONFIRMED_EVENT, refresh);
  resumeSignIn();
  document.addEventListener('visibilitychange', back);
  return { refresh, stop: () => { stopped = true; clearTimeout(timer); window.removeEventListener('focus', back); window.removeEventListener(CONFIRMED_EVENT, refresh); document.removeEventListener('visibilitychange', back); } };
}

/** The time a confirmation lasts, as a sentence, or null while there is none (or no limit). */
export const confirmedText = c => c?.status === 'confirmed' && c.confirmed_until ? `You confirmed it is you; that lasts until ${time(c.confirmed_until)}.` : null;

/** A request that ends before the wait for a first passkey does. */
function endsFirst(c, expiresAt) {
  if (!expiresAt) return null;
  const starts = c.first_passkey?.active_at ?? Date.now() + FIRST_PASSKEY_MS;
  if (starts <= expiresAt * 1000) return null;
  return h('p', { id: 'request-ends-first' }, h('strong', {}, 'This request will end first. '),
    `It stays open until ${date(expiresAt, true)}, and the passkey ${c.first_passkey ? 'starts' : 'would start'} later. After it starts, have the device or app ask again and open the new link. With the command line, `,
    h('code', {}, 'dba enroll … --wait 345600'), ' makes a request that stays open for 96 hours.');
}

/**
 * The step for confirming it is you: what is needed, and the control that does it.
 * @param {any} c GET /api/v1/session/confirmation's answer (status, gates, first_passkey, ways)
 * @param {{ refresh: () => Promise<void>, expiresAt?: number, link?: boolean, beforeLeaving?: () => void }} options
 *   expiresAt: when the request ends (seconds); link: this page can be finished in another window;
 *   beforeLeaving: save what was typed, before signing in again reloads the page
 * @returns {HTMLElement}
 */
export function confirmationStep(c, { refresh, expiresAt, link = false, beforeLeaving }) {
  const slot = h('div', { class: 'stack', id: 'confirm-step' });
  if (c.status === 'sign_in_again') {
    const why = hint(`Signs you out, then shows the sign-in button here. Use the same Google or GitHub account. ${link ? 'This request stays open, with the changes you made.' : 'You come back to this page.'}`);
    const button = h('button', { type: 'button', id: 'sign-in-again' }, 'Sign in again');
    button.addEventListener('click', async () => {
      button.disabled = true; beforeLeaving?.();
      if (authMode() !== 'clerk' || !await reauthenticate()) { button.disabled = false; await refresh(); }
    });
    replace(slot, h('p', {}, `Your last sign-in was more than ${c.max_age_minutes} minutes ago.`), h('div', { class: 'actions' }, describe(button, why)), why);
    return slot;
  }
  const signIn = c.sign_in ? signInToConfirm({ onDone: refresh, beforeLeaving }) : null;
  if (c.status === 'sign_in_here') { replace(slot, signIn); return slot; }
  if (c.status === 'ask_gate') {
    const why = hint(`Asks ${gateNames(c.gates)}. Nothing else happens until you press the button that decides.`);
    const button = h('button', { type: 'button', id: 'confirm-now' }, 'Confirm it is you');
    button.addEventListener('click', async () => { button.disabled = true; replace(slot, await reverifyPanel({ onDone: refresh, beforeLeaving })); });
    replace(slot, h('div', { class: 'actions' }, describe(button, why)), why, signIn);
    return slot;
  }
  // Nothing here can confirm this browser. A request can be finished in another window, where
  // getting in counts as a confirmation: shorter than adding a gate there and coming back.
  const elsewhere = link && c.status === 'other_browser' && (c.ways.google_or_github || c.ways.recovery_codes_left > 0);
  const help = h('div', {});
  noGateHelp(refresh).then(node => replace(help, node));
  replace(slot,
    elsewhere ? h('div', { id: 'finish-elsewhere' },
      h('p', {}, h('strong', {}, 'Quickest: finish this in a private window. '),
        c.ways.google_or_github ? 'Open this page’s link there, sign in with the Google or GitHub account that opens this account, and approve it there within 10 minutes.'
          : ['In a private window, ', h('a', { href: '/recover.html', target: '_blank', rel: 'noopener' }, 'recover the account'), ' with a recovery code, then open this page’s link there and approve it within 10 minutes.']),
      h('div', { class: 'actions' }, copyLink())) : null,
    elsewhere ? h('details', {}, h('summary', {}, 'Or set this browser up, so that it can confirm it is you from now on'), help) : help,
    c.status === 'other_browser' ? null : endsFirst(c, expiresAt));
  return slot;
}

/** The steps left before a decision, as a panel at the top of the page. */
export function stepsPanel(title, steps) {
  return h('section', { class: 'panel', id: 'readiness', 'aria-labelledby': 'readiness-title' },
    h('h2', { id: 'readiness-title' }, title),
    h('p', {}, 'Nothing has been decided or charged yet. The button appears as soon as this is done.'),
    h('ol', { class: 'stack' }, steps.map(([heading, ...body]) => h('li', {}, h('strong', {}, heading), ...body))));
}

/** "Check again", for a step finished somewhere this page cannot see. */
export const checkAgain = refresh => h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: refresh }, 'Check again'), 'Looks again at what is still missing. This also happens when you come back to this window.'));

/**
 * The Account page's section: whether this browser can confirm it is you now, before anything needs it.
 * @param {() => Promise<any>} load reads GET /api/v1/session/confirmation
 * @param {(confirmation: any) => void} [onState] told each answer (null: it could not be read)
 */
export function confirmationSection(load, onState) {
  const box = h('div', { id: 'confirmation-status' });
  const draw = (state, refresh) => {
    const c = state.confirmation;
    const lead = {
      confirmed: confirmedText(c) || 'This sign-in counts as confirmed.',
      sign_in_again: 'Ready. When a change needs it, you sign in again with Google or GitHub.',
      ask_gate: `Ready. When a change needs it, this browser asks ${gateNames(c.gates)}.`,
      sign_in_here: 'Ready. When a change needs it, you sign in with Google or GitHub here, and this browser stays signed in as your device.',
      other_browser: 'Not ready: nothing set up can confirm this browser, but you can get in from another one.',
      waiting: 'Not ready yet: the first passkey is still waiting to start.',
      add_passkey: 'Not ready: this account has nothing set up that can confirm it is you.'
    }[c.status];
    const ready = ['confirmed', 'sign_in_again', 'sign_in_here', 'ask_gate'].includes(c.status);
    return [
      notice(ready ? 'success' : 'warn', h('span', { id: 'confirmation-lead' }, lead)),
      h('p', { class: 'muted small' }, 'Creating API keys, changing gates, making recovery codes, raising limits and approving devices that act on this account need proof from the last 10 minutes that it is you. Everything else works without it. ',
        h('a', { href: '/docs/accounts.html#confirm' }, 'More about confirming'), '.'),
      c.status === 'confirmed' ? null : confirmationStep(c, { refresh })
    ];
  };
  const watch = watchReadiness(box, { load: async () => {
    const confirmation = await load().catch(error => { onState?.(null); throw error; });
    onState?.(confirmation);
    return { ready: true, confirmation };
  }, draw: (state, refresh) => draw(state, refresh), onReady: () => { if (!box.isConnected) watch.stop(); } });
  return { box, refresh: watch.refresh };
}

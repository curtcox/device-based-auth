/**
 * Confirm it is you in a browser that is one of the account's devices, by signing in with Google or
 * GitHub (^confirm-by-sign-in). The browser stays signed in as a device: the sign-in is only sent
 * as proof, then ended. Signing in may take the whole page to Google or GitHub and back, so a note
 * kept for this tab lets the page finish when it returns.
 */
import { api } from './api.js';
import { authMode, clerkSignInToken, endClerkSession } from './auth.js';
import { h, replace } from './html.js';
import { hint, describe } from './help.js';
import { errorNotice } from './errors.js';

const PENDING = 'dba-confirm-sign-in';
const PENDING_MS = 10 * 60000;
/** Sent on window when a confirmation that began before a redirect ends; detail is its error, or null. */
export const CONFIRMED_EVENT = 'dba-confirmed';

const note = value => { try { if (value) sessionStorage.setItem(PENDING, String(value)); else sessionStorage.removeItem(PENDING); } catch { /* private mode: press the button again after returning */ } };
const pending = () => { try { return Date.now() - Number(sessionStorage.getItem(PENDING)) < PENDING_MS; } catch { return false; } };

async function confirm(fresh) {
  const session_token = await clerkSignInToken({ fresh });
  try { await api('/api/v1/session/reverify', { method: 'POST', body: { session_token } }); }
  finally { note(null); await endClerkSession().catch(() => {}); }
}

let resumed = null;
/** Finish a confirmation that took the page to Google or GitHub. Does nothing otherwise. */
export function resumeSignIn() {
  if (authMode() !== 'device' || !pending()) return;
  resumed ||= confirm(false).then(() => null, error => error)
    .then(detail => window.dispatchEvent(new CustomEvent(CONFIRMED_EVENT, { detail })));
}

/**
 * The button that signs in to confirm, with what it does.
 * @param {{ onDone: () => void, beforeLeaving?: () => void }} options beforeLeaving: save what was
 *   typed, as the page may go to Google or GitHub and come back
 * @returns {HTMLElement}
 */
export function signInToConfirm({ onDone, beforeLeaving }) {
  const out = h('div', {});
  const why = hint('Opens the sign-in window. Use the Google or GitHub account that opens this account. This browser stays signed in as your device, and you come back to this page.');
  const button = h('button', { type: 'button', id: 'confirm-by-sign-in' }, 'Confirm with Google or GitHub');
  button.addEventListener('click', async () => {
    replace(out); beforeLeaving?.(); note(Date.now());
    // The button stays usable: closing the sign-in window is not reported, so it may be pressed again.
    try { await confirm(true); onDone(); }
    catch (error) { note(null); replace(out, errorNotice(error, 'Not confirmed: ')); }
  });
  return h('div', { class: 'stack' }, h('div', { class: 'actions' }, describe(button, why)), why, out);
}

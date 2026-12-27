/**
 * Confirm it is you in a browser that is one of the account's devices, by signing in with Google or
 * GitHub (^confirm-by-sign-in). The sign-in is only sent as proof, then ended (sign-in-trip.js).
 */
import { api } from './api.js';
import { actingAccount, replacedAccount } from './auth.js';
import { h, replace } from './html.js';
import { hint, describe } from './help.js';
import { errorNotice } from './errors.js';
import { signInTrip } from './sign-in-trip.js';

const trip = signInTrip('dba-confirm-sign-in');
/** Sent on window when a confirmation that began before a redirect ends; detail is its error, or null. */
export const CONFIRMED_EVENT = 'dba-confirmed';

const confirm = fresh => trip.take(fresh, session_token => api('/api/v1/session/reverify', { method: 'POST', body: { session_token } }));

let resumed = null;
/** Finish a confirmation that took the page to Google or GitHub. Does nothing otherwise. */
export function resumeSignIn() {
  if (!trip.returning()) return;
  resumed ||= confirm(false).then(done => (done ? null : undefined), error => error)
    .then(detail => { if (detail !== undefined) window.dispatchEvent(new CustomEvent(CONFIRMED_EVENT, { detail })); });
}

/**
 * The button that signs in to confirm, with what it does.
 * @param {{ onDone: () => void, beforeLeaving?: () => void }} options beforeLeaving: save what was
 *   typed, as the page may go to Google or GitHub and come back
 * @returns {HTMLElement}
 */
export function signInToConfirm({ onDone, beforeLeaving }) {
  const out = h('div', {});
  const ends = replacedAccount();
  const why = hint('Opens the sign-in window. Use the Google or GitHub account that opens this account. This browser stays signed in as your device, and you come back to this page.',
    ends && ends.account !== actingAccount() ? ` It holds one Google or GitHub sign-in at a time, so it signs you out of ${ends.account} here.` : null);
  const button = h('button', { type: 'button', id: 'confirm-by-sign-in' }, 'Confirm with Google or GitHub');
  button.addEventListener('click', async () => {
    replace(out); beforeLeaving?.(); trip.begin();
    // The button stays usable: closing the sign-in window is not reported, so it may be pressed again.
    try { if (await confirm(true)) onDone(); }
    catch (error) { trip.cancel(); replace(out, errorNotice(error, 'Not confirmed: ')); }
  });
  return h('div', { class: 'stack' }, h('div', { class: 'actions' }, describe(button, why)), why, out);
}

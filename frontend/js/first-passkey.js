/**
 * A first passkey for an account nothing else can confirm (src/durable-objects/account/
 * first-passkey.js): this browser may register one that starts counting after 72 hours. Until
 * then every dashboard page shows it, and any signed-in browser can cancel it.
 */
import { api } from './api.js';
import { h, replace, date, notice } from './html.js';
import { withHelp, hint } from './help.js';
import { registerPasskey } from './register-passkey.js';
import { errorNotice } from './errors.js';

/** A link to what the accounts guide says about the wait, or about the warning. */
const guide = (section, text) => h('a', { href: `/docs/accounts.html#${section}`, target: '_blank', rel: 'noopener' }, text);

/** The offer to register one: a button, and what happens next. */
export function firstPasskeyOffer() {
  const box = h('div', { class: 'stack', id: 'first-passkey' });
  const add = h('button', { type: 'button' }, 'Add a passkey that starts in 72 hours');
  add.addEventListener('click', async () => {
    add.disabled = true;
    try {
      const gate = await registerPasskey(api, { label: 'Account passkey', user_verification: 'required', delayed: true });
      replace(box, notice('success', h('strong', {}, 'Passkey added. '), `It starts on ${date(gate.active_at)}. Keep this browser signed in until then: signing out or revoking it cancels the passkey.`));
    } catch (error) {
      add.disabled = false;
      replace(box, offer, error.name === 'NotAllowedError' ? notice('error', 'The passkey was not made (cancelled or timed out). Nothing was added.') : errorNotice(error));
    }
  });
  const offer = h('div', { class: 'actions' }, withHelp(add, 'Your browser asks you to make a passkey with a PIN, fingerprint or face. After 72 hours it can confirm it is you and let a new browser in. Until then it does nothing, every signed-in browser shows it, and any of them can cancel it.'),
    guide('first-passkey', 'Why the wait, and what works meanwhile'));
  replace(box, offer);
  return box;
}

/** "Starts on …" for a passkey that is already waiting. */
export const firstPasskeyWait = wait => h('p', { id: 'first-passkey-wait' }, 'The passkey ', h('strong', {}, `“${wait.label}”`), ` is waiting and starts on ${date(wait.active_at)}. Keep this browser signed in until then, then come back and confirm with it. `, guide('first-passkey', 'Why the wait, and what works meanwhile'), '.');

/**
 * The warning on every dashboard page while a passkey waits.
 * @param {{ gate: string, label: string, active_at: number }} wait
 * @param {{ confirmButton: Function, onCancelled: () => Promise<void> }} options
 */
export function firstPasskeyWarning(wait, { confirmButton, onCancelled }) {
  const text = hint('Cancel it if you did not add it, then revoke the browser that did on the Devices page. If it is yours, do nothing; cancelling means waiting 72 hours again.');
  return notice('warn', h('span', { id: 'first-passkey-warning' }, h('strong', {}, 'A passkey is about to get control of this account. '),
    `“${wait.label}” starts on ${date(wait.active_at)}. From then on it can confirm account changes and let a new browser in. `,
  guide('first-passkey-warning', 'What this means, and whether to cancel'), '. '),
  confirmButton('Cancel passkey', `Cancel “${wait.label}”?`, async () => { await api(`/api/v1/gates/${encodeURIComponent(wait.gate)}`, { method: 'DELETE' }); await onCancelled(); }, { describedBy: text }), h('br'), text);
}

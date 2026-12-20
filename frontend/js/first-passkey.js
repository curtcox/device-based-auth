/**
 * A first passkey for an account nothing else can confirm (src/durable-objects/account/
 * first-passkey.js): this browser may register one that starts counting after 72 hours. Until
 * then every dashboard page shows it, and any signed-in browser can cancel it.
 */
import { api } from './api.js';
import { currentDevice } from './auth.js';
import { h, replace, date, notice } from './html.js';
import { withHelp, hint } from './help.js';
import { registerPasskey } from './register-passkey.js';
import { errorNotice } from './errors.js';

/** A link to what the accounts guide says about the wait, or about the warning. */
const guide = (section, text) => h('a', { href: `/docs/accounts.html#${section}`, target: '_blank', rel: 'noopener' }, text);

const WAIT_MS = 72 * 3600 * 1000;

/** Why there is a wait and what it means, beside the offer and while one waits. `starts`: in ms. */
const reasons = (starts, added) => h('ul', { class: 'small', id: 'first-passkey-reasons' },
  h('li', {}, h('strong', {}, 'Why wait? '), 'Anyone using your browser could press the same button, and a passkey can take over the account. The wait gives you time to notice and cancel.'),
  h('li', {}, h('strong', {}, 'When does it start? '), added ? `On ${date(starts)}.` : `72 hours after you add it: on ${date(starts)} if you add it now.`),
  h('li', {}, h('strong', {}, 'What works meanwhile? '), 'Everything that does not ask you to confirm it is you, including approving devices for other sites. API keys, gates, recovery codes, raised limits and devices that can change this account have to wait.'),
  h('li', {}, h('strong', {}, 'What cancels it? '), 'Signing out of the browser that added it, or revoking that browser.'),
  h('li', {}, h('strong', {}, 'Will you wait again? '), 'No. Once it has started, it can confirm other gates at once.'));

/** The offer to register one: what the wait means, a button, and what happens next. */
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
    guide('first-passkey', 'More about the wait'));
  replace(box, reasons(Date.now() + WAIT_MS, false), offer);
  return box;
}

/** "Starts on …" for a passkey that is already waiting. */
export const firstPasskeyWait = wait => h('div', { id: 'first-passkey-wait' }, 'The passkey ', h('strong', {}, `“${wait.label}”`), ` is waiting and starts on ${date(wait.active_at)}. Keep this browser signed in until then, then come back and confirm with it. `, guide('first-passkey', 'More about the wait'), '.', reasons(wait.active_at, true));

/**
 * The notice on every dashboard page while a passkey waits: calm in the browser that added it, an
 * alarm in any other.
 * @param {{ gate: string, label: string, requested_at: number, active_at: number, added_by?: { cid: string, name: string | null } }} wait
 * @param {{ confirmButton: Function, onCancelled: () => Promise<void> }} options
 */
export function firstPasskeyWarning(wait, { confirmButton, onCancelled }) {
  const by = wait.added_by;
  const mine = !!by && currentDevice()?.payload.cid === by.cid;
  const text = hint(mine ? 'If you added it, do nothing; cancelling means waiting 72 hours again. If you did not, somebody has used this browser: cancel it.'
    : 'Cancel it if you did not add it, then revoke the browser that did on the Devices page. If it is yours, do nothing; cancelling means waiting 72 hours again.');
  const added = `${by?.name ? `the browser “${by.name}”` : 'a browser signed in to this account'} on ${date(wait.requested_at)}`;
  return notice(mine ? 'info' : 'warn', h('span', { id: 'first-passkey-warning', dataset: { mine: String(mine) } },
    h('strong', {}, mine ? `Your passkey starts on ${date(wait.active_at)}. ` : 'A passkey is about to get control of this account. '),
    mine ? `“${wait.label}” was added from this browser on ${date(wait.requested_at)}. Stay signed in here until it starts. `
      : `“${wait.label}” was added by ${added}, not by this browser. It starts on ${date(wait.active_at)}. `,
    'From then on it can confirm account changes and let a new browser in. ',
    guide('first-passkey-warning', 'What this means, and whether to cancel'), '. '),
  confirmButton('Cancel passkey', `Cancel “${wait.label}”?`, async () => { await api(`/api/v1/gates/${encodeURIComponent(wait.gate)}`, { method: 'DELETE' }); await onCancelled(); }, { describedBy: text }), h('br'), text);
}

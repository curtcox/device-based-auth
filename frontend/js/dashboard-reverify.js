/**
 * "Confirm it is you" for a dashboard signed in with this browser's own device credential
 * (task B9, done/clerk_free_accounts.md §3.4). Operations that need a recent sign-in (API keys,
 * devices with dba:* permissions, gates, recovery codes, raised limits) ask one of the owner's
 * gates instead of a password: a code from an authenticator app typed here, a passkey or security
 * key on the approval page, or another of the owner's devices typing the number shown here.
 */
import { api } from './api.js';
import { authMode, reauthenticate } from './auth.js';
import { h, replace, notice } from './html.js';
import { labeled, withHelp, hint, describe } from './help.js';

/**
 * What a page outside the dashboard shows when an operation needs a recent sign-in (403
 * reverification_required): a button that signs in again, or asks one of the owner's gates and
 * then offers to repeat the refused operation. The server's message is written for API callers,
 * so the page says in `what` what was refused instead.
 * @param {{ what: string, retry: () => void }} options
 * @returns {HTMLElement}
 */
export function reverifyNotice({ what, retry }) {
  const why = hint(authMode() === 'clerk' ? 'Signs you out, then shows the sign-in panel here. This request stays open.' : 'Asks one of your gates (an authenticator app, a passkey or security key, or another of your devices). Then you can try again here.');
  const open = h('button', { type: 'button', class: 'link' }, authMode() === 'clerk' ? 'Sign in again' : 'Confirm it is you');
  const box = notice('warn', h('strong', {}, 'Please confirm it is you. '), `${what} Nothing has been done yet. `, describe(open, why), h('br'), why);
  open.addEventListener('click', async () => {
    open.disabled = true;
    if (authMode() === 'clerk') { await reauthenticate(); return; }
    replace(box, await reverifyPanel({ retry }));
  });
  return box;
}

/**
 * A panel that opens (or reads) a re-verification and polls it until a gate answers.
 * @param {{ onDone?: () => void, retry?: () => void }} options onDone runs once it is confirmed;
 *   retry, when given, is offered as a "Try again" button that repeats the refused operation
 * @returns {Promise<HTMLElement>}
 */
export async function reverifyPanel({ onDone, retry } = {}) {
  const panel = h('div', { class: 'stack', id: 'reverify-panel' });
  let timer = null; let shown = null;
  const stop = () => { clearInterval(timer); timer = null; };

  const ask = async answer => {
    if (!panel.isConnected && shown !== null) { stop(); return; }
    let result;
    try { result = await api('/api/v1/session/reverify', { method: 'POST', body: answer || {} }); }
    catch (error) {
      if (error.code === 'no_reverify_gate') {
        stop();
        replace(panel, notice('warn', 'No eligible gate can confirm this session. If you already set up a recovery method, keep this browser signed in and open ',
          h('a', { href: '/recover.html' }, 'account recovery'), ' in a separate browser profile. You can also sign in again with a previously linked sign-in. Without an existing way to verify ownership, account setup is blocked.'));
        return;
      }
      if (answer) { replace(status, notice('error', error.message)); return; }
      stop(); replace(panel, notice('error', error.message)); return;
    }
    if (result.status === 'reverified') {
      stop();
      const again = retry ? h('button', { type: 'button', id: 'reverify-retry', onclick: () => { again.disabled = true; retry(); } }, 'Try again') : null;
      replace(panel, notice('success', h('strong', {}, 'Confirmed. '), `For the next 10 minutes this browser can do what needs a recent sign-in. ${retry ? '' : 'Try again now.'}`),
        again ? h('div', { class: 'actions' }, withHelp(again, 'Repeats the change that asked you to confirm, exactly as you made it.')) : null);
      onDone?.(); return;
    }
    if (result.status === 'denied') {
      stop();
      const why = hint('Opens a new request to your gates, with a new number.');
      replace(panel, notice('error', 'Not confirmed: a gate refused, or nobody answered in time. ', describe(h('button', { type: 'button', class: 'link', onclick: () => { shown = null; ask(); } }, 'Ask again'), why), h('br'), why));
      return;
    }
    const req = result.gate_request;
    const factors = req.factors?.entries?.[0]?.gates || [];
    // Polls leave the page alone while nothing changed, so a half-typed code stays.
    const shape = JSON.stringify([req.id, req.entries.map(e => e.outcome)]);
    if (shape === shown && !answer) return;
    shown = shape;
    const totp = factors.filter(g => g.kind === 'totp').map(g => {
      const input = h('input', { inputmode: 'numeric', maxlength: 6, autocomplete: 'one-time-code', 'aria-label': `Code from ${g.label}` });
      const form = h('form', { class: 'row' }, labeled(`Code from “${g.label}”`, input, `The 6-digit code the authenticator app “${g.label}” shows now.`),
        h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Confirm with code'), 'Checks the code; if it is right, this browser counts as recently signed in for 10 minutes.')));
      form.addEventListener('submit', event => { event.preventDefault(); ask({ gate: g.id, totp: { code: input.value.trim() } }); });
      return form;
    });
    const keys = factors.some(g => g.kind === 'webauthn') && req.approve_url
      ? h('p', {}, h('a', { href: req.approve_url, target: '_blank', rel: 'noopener' }, 'Confirm with a passkey or security key'), ` (opens the approval page; type the number ${req.number} there).`)
      : null;
    const devices = req.entries[0]?.gates.some(g => g.kind === 'dba-device')
      ? h('p', {}, 'Or approve on another of your devices, typing the number shown here.')
      : null;
    replace(panel,
      h('p', { class: 'muted' }, 'Some changes need proof that it is really you at this browser. Confirm with one of your gates; nothing changes until you do.'),
      h('p', {}, 'Number ', h('strong', { class: 'mono', id: 'reverify-number' }, req.number), ' — whoever approves elsewhere types this number.'),
      ...totp, keys, devices, status);
    if (!timer) timer = setInterval(() => ask(), Math.max(2, req.retry_after || 2) * 1000);
  };
  const status = h('div', { class: 'reverify-status' });
  await ask();
  return panel;
}

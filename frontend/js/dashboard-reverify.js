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
import { errorNotice, errorDocsLink } from './errors.js';
import { signInToConfirm } from './confirm-sign-in.js';
import { onAnotherDevice } from './passkey-elsewhere.js';
import { firstPasskeyOffer, firstPasskeyWait } from './first-passkey.js';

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
 * Nothing can confirm this browser: say why, and the ways in this account really has. Another
 * browser that gets in by one of them counts as a recent sign-in for ten minutes, long enough to
 * add a gate, which then confirms this one.
 * @param {() => void} again asks for the confirmation once more
 */
export async function noGateHelp(again) {
  const docs = errorDocsLink({ code: 'no_reverify_gate', status: 409 });
  const why = h('p', {}, h('strong', {}, 'This account has nothing set up that can confirm it is you. '),
    'This change needs proof from something other than this browser: a passkey or security key, an authenticator app, or another of your devices, added on the Gates page. None is set up and active. ', docs, '.');
  let account; let recovery;
  try { [account, recovery] = await Promise.all([api('/api/v1/account'), api('/api/v1/account/recovery')]); }
  catch (error) { return h('div', { class: 'stack' }, notice('warn', why), errorNotice(error, 'Your ways back in could not be read: ')); }
  const codes = recovery.recovery_codes_left;
  const recover = text => h('a', { href: '/recover.html', target: '_blank', rel: 'noopener' }, text);
  const ways = [
    account.google_or_github ? ['sign in on the ', h('a', { href: '/app.html', target: '_blank', rel: 'noopener' }, 'dashboard'), ' with Google or GitHub'] : null,
    codes ? [recover('recover the account'), ` with one of your ${codes} unused recovery code${codes === 1 ? '' : 's'}`] : null,
    recovery.recovery_email ? [recover('recover the account'), ` by email to ${recovery.recovery_email} (this one takes 72 hours)`] : null
  ].filter(Boolean);
  if (!ways.length) {
    const wait = account.first_passkey;
    return h('div', { class: 'stack', id: 'reverify-no-gate' }, notice('warn', why,
      wait ? firstPasskeyWait(wait) : h('p', {}, 'It also has no Google or GitHub sign-in, unused recovery code or verified email, which could prove it at once. If this account is new, its first ten minutes, when a passkey works at once, have passed. You can still add a passkey from this browser, but it starts only after 72 hours.')),
    h('p', { class: 'small' }, 'Faster, if you made an API key with ', h('code', {}, 'gates:write'), ' earlier: it can add an authenticator app now. ',
      h('a', { href: '/docs/accounts.html#no-gate', target: '_blank', rel: 'noopener' }, 'How to use the key, or move your balance to a new account'), '.'),
    wait ? h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: again }, 'Check again'), 'Looks for a gate that can confirm it is you, and asks it. Nothing is changed by looking.')) : firstPasskeyOffer());
  }
  return h('div', { class: 'stack', id: 'reverify-no-gate' }, notice('warn', why,
    h('p', {}, 'To fix it:'),
    h('ol', {},
      h('li', {}, 'Keep this page open. In a private window or another browser profile, ', ways.length === 1 ? ways[0] : ['do one of these:', h('ul', {}, ways.map(way => h('li', {}, way)))], '.'),
      h('li', {}, 'Check that the Account page there shows the same account id: ', h('span', { class: 'mono' }, account.account), '.'),
      h('li', {}, 'There, within 10 minutes, open ', h('strong', {}, 'Gates'), ' and add a passkey, a security key or an authenticator app.'),
      h('li', {}, 'Come back here and press ', h('strong', {}, 'Check again'), '.')),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'secondary', onclick: again }, 'Check again'), 'Looks for a gate that can confirm it is you, and asks it. Nothing is changed by looking.'))));
}

/** The gates this page can answer for a request. */
const factorsOf = req => req.factors?.entries?.[0]?.gates || [];

/**
 * A panel that opens (or reads) a re-verification and polls it until a gate answers.
 * @param {{ onDone?: () => void, retry?: () => void }} options onDone runs once it is confirmed;
 *   retry, when given, is offered as a "Try again" button that repeats the refused operation
 * @param {() => void} [options.beforeLeaving] saves what was typed, as signing in may leave the page
 * @returns {Promise<HTMLElement>}
 */
export async function reverifyPanel({ onDone, retry, beforeLeaving } = {}) {
  const panel = h('div', { class: 'stack', id: 'reverify-panel' });
  let timer = null; let shown = null;
  const stop = () => { clearInterval(timer); timer = null; };

  const confirmed = () => {
    stop();
    const again = retry ? h('button', { type: 'button', id: 'reverify-retry', onclick: () => { again.disabled = true; retry(); } }, 'Try again') : null;
    replace(panel, notice('success', h('strong', {}, 'Confirmed. '), `For the next 10 minutes this browser can do what needs a recent sign-in. ${retry ? '' : 'Try again now.'}`),
      again ? h('div', { class: 'actions' }, withHelp(again, 'Repeats the change that asked you to confirm, exactly as you made it.')) : null);
    onDone?.();
  };

  const ask = async answer => {
    if (!panel.isConnected && shown !== null) { stop(); return; }
    let result;
    try { result = await api('/api/v1/session/reverify', { method: 'POST', body: answer || {} }); }
    catch (error) {
      if (error.code === 'no_reverify_gate') {
        stop();
        replace(panel, await noGateHelp(() => { shown = null; ask(); }));
        return;
      }
      if (answer) { replace(status, errorNotice(error)); return; }
      stop(); replace(panel, errorNotice(error)); return;
    }
    if (result.status === 'reverified') { confirmed(); return; }
    if (result.status === 'denied') {
      stop();
      const why = hint('Opens a new request to your gates, with a new number.');
      replace(panel, notice('error', 'Not confirmed: a gate refused, or nobody answered in time. ', describe(h('button', { type: 'button', class: 'link', onclick: () => { shown = null; ask(); } }, 'Ask again'), why), h('br'), why), signIn);
      return;
    }
    const req = result.gate_request;
    const factors = factorsOf(req);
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
      ? [h('p', {}, h('a', { href: req.approve_url, target: '_blank', rel: 'noopener' }, 'Confirm with a passkey or security key'), ` (opens the approval page; type the number ${req.number} there).`), onAnotherDevice(req.approve_url, req.number)]
      : null;
    const devices = req.entries[0]?.gates.some(g => g.kind === 'dba-device')
      ? h('p', {}, 'Or approve on another of your devices, typing the number shown here.')
      : null;
    replace(panel,
      h('p', { class: 'muted' }, 'Some changes need proof that it is really you at this browser. Confirm with one of your gates; nothing changes until you do.'),
      h('p', {}, 'Number ', h('strong', { class: 'mono', id: 'reverify-number' }, req.number), ' — whoever approves elsewhere types this number.'),
      ...totp, keys, devices, signIn, status);
    if (!timer) timer = setInterval(() => ask(), Math.max(2, req.retry_after || 2) * 1000);
  };
  const status = h('div', { class: 'reverify-status' });
  // A Google or GitHub sign-in confirms as well as a gate, and is the way when there is no gate.
  const how = await api('/api/v1/session/confirmation').catch(() => null);
  const signIn = how?.sign_in ? signInToConfirm({ onDone: confirmed, beforeLeaving }) : null;
  if (signIn && !how.gates.length) replace(panel, h('p', { class: 'muted' }, 'Some changes need proof that it is really you at this browser. Nothing changes until you confirm.'), signIn);
  else await ask();
  return panel;
}

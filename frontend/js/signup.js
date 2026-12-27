/**
 * Create an account with this browser and a card (task B9, done/clerk_free_accounts.md §3.2):
 * the SDK makes a non-extractable key in a slot of its own, the person pays the first
 * deposit through tally (the shared ledger, which takes the card on Stripe Checkout), and the
 * account is created bound to that key once the payment reaches its DBA allowance. The
 * page then offers a way back in while the payment still counts as a recent sign-in (ten minutes).
 */
import { deviceAccounts, getConfig, joiningSlot, settleDevice } from './auth.js';
import { api, ApiError } from './api.js';
import { registerPasskey } from './register-passkey.js';
import { h, $, replace, notice, usd } from './html.js';
import { labeled, checkLabel, withHelp, describe } from './help.js';
import { errorNotice } from './errors.js';
import { deviceName } from './device-name.js';

const root = $('#signup-root');
/** The slot this sign-up waits in, then the browser's device for the new account. */
let dba = null;
const DEPOSITS = [500, 1000, 2000];

/** The form: deposit, device name, terms, then Checkout. */
async function form() {
  const config = await api('/api/public/config', { auth: false });
  const quote = h('p', { class: 'muted small', id: 'signup-quote' });
  const amount = h('select', { name: 'credit' }, DEPOSITS.map(c => h('option', { value: c }, usd(c * 10000))));
  const showQuote = async () => { try { const q = await api('/api/v1/signup?dry_run=1', { method: 'POST', auth: false, body: { credit_cents: Number(amount.value) } }); replace(quote, `You pay ${usd(q.total_cents * 10000)}: ${usd(q.credit_cents * 10000)} of credit, ${usd(q.card_cost_cents * 10000)} card cost${q.topup_fee_cents ? ` and a ${usd(q.topup_fee_cents * 10000)} tally fee towards fixed costs` : ''}.`); } catch { replace(quote); } };
  amount.addEventListener('change', showQuote);
  describe(amount, quote); // the live quote is part of the deposit's help
  const terms = h('input', { type: 'checkbox', name: 'terms', required: true });
  const out = h('div', {});
  const submit = h('button', { type: 'submit' }, 'Continue to payment');
  const el = h('form', { class: 'stack', id: 'signup-form' },
    labeled('First deposit', amount, `The credit your account starts with. Your first charge, ${usd(config.prices.issue)} for this browser's own credential, comes out of it. New accounts can pay at most $20 at a time in their first week; you can add more later from the dashboard.`), quote,
    labeled('Name for this browser', h('input', { name: 'name', value: deviceName(), maxlength: 80, required: true }), 'What this browser is called on your account, so you can tell it from your other devices in the dashboard (for example, the computer it is on). Up to 80 characters.'),
    checkLabel(terms, h('span', {}, ' I accept the ', h('a', { href: '/terms.html', target: '_blank' }, 'terms'), ' and the ', h('a', { href: '/privacy.html', target: '_blank' }, 'privacy policy'), '.'), 'Required: the account is created under these. The links open in a new tab.'),
    h('div', { class: 'actions' }, withHelp(submit, 'Makes this browser\'s key, then takes you to the card payment page (Stripe Checkout, run by tally, our payment ledger) for the total above. You are charged only if you pay there. Once the payment arrives, the account is created and this browser is its only way in until you add another.')),
    h('p', { class: 'muted small' }, `Credit never expires. Each credential costs ${usd(config.prices.issue)}; see `, h('a', { href: '/pricing.html' }, 'pricing'), '. Already have an account? ', h('a', { href: '/app.html' }, 'Sign in'), '. Lost your devices? ', h('a', { href: '/recover.html' }, 'Recover your account'), '.'),
    out);
  el.addEventListener('submit', async event => {
    event.preventDefault();
    el.querySelector('button[type=submit]').disabled = true;
    try {
      const started = await dba.signUp({ creditCents: Number(amount.value), acceptTerms: terms.checked, device: { name: el.elements.name.value.trim() }, replace: true });
      if (started.local_payment) await paying(); else location.assign(started.url);
    } catch (error) { replace(out, errorNotice(error)); el.querySelector('button[type=submit]').disabled = false; }
  });
  replace(root, el);
  showQuote();
}

/** Back from Checkout (or a local server): wait for the payment, then the credential. */
async function paying() {
  const status = h('p', { id: 'signup-status' }, 'Waiting for your payment to arrive…');
  const local = dba.pending.local_payment
    ? h('button', { type: 'button', id: 'local-pay', onclick: async () => { await api('/api/v1/dev/signup-paid', { method: 'POST', auth: false, body: { ticket: dba.pending.ticket } }); } }, 'Pay (local development: no card)')
    : null;
  const again = h('button', { type: 'button', class: 'secondary', onclick: async () => { await dba.forget(); form(); } }, 'Start over');
  replace(root, status,
    h('p', { class: 'muted small' }, 'You can close this page: opening it again in this browser, within 30 days, picks up this sign-up where it is.'),
    local ? withHelp(local, 'Local development server only: marks this sign-up paid with the deposit you chose, without a card, as a real payment would.') : null,
    h('p', { class: 'muted small' }, 'Cancelled the payment, or nothing happens? ', withHelp(again, 'Only if you did not pay: this browser forgets its new key and this sign-up, and shows the form again. A payment that did go through stays tied to the forgotten key, and this browser can no longer finish that sign-up.')));
  try {
    await dba.finish({ timeoutMs: 30 * 60000 });
    dba = await settleDevice(dba);
    ready();
  } catch (error) { replace(status, errorNotice(error)); }
}

/** Use the device just issued by signup, even if this browser has another sign-in. */
async function setupRequest(path, { method = 'POST', body } = {}) {
  const response = await dba.fetch(path, {
    method,
    headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const result = await response.json();
  if (!response.ok) throw new ApiError(result?.error || `HTTP ${response.status}`, { code: result?.code, status: response.status });
  return result;
}

function setupError(error) {
  if (error.code === 'reverification_required') {
    return notice('warn', 'The setup window expired. If you registered a passkey, open the ',
      h('a', { href: '/app.html#gates' }, 'Gates page'), ' to confirm it is you. If you saved recovery codes, keep this browser signed in and ',
      h('a', { href: '/recover.html' }, 'recover the account'), ' in a separate browser profile. Setup requires an existing way to verify ownership.');
  }
  return (error.name === 'NotAllowedError' ? notice('error', 'The passkey did not answer. Try again when your authenticator is ready.') : errorNotice(error));
}

/** Does this server send email? Only then can an address be verified as a way back in. */
let mails = false;

/** Set up two ways back in while the payment counts as a recent sign-in. */
function ready() {
  const account = dba.payload.acct;
  const passkey = h('div', { id: 'signup-passkey', 'aria-live': 'polite' });
  const codes = h('div', { id: 'signup-codes', 'aria-live': 'polite' });
  const skip = h('div', { class: 'muted small' });
  const add = h('button', { type: 'button', onclick: async () => {
    add.disabled = true;
    replace(passkey);
    try {
      await registerPasskey(setupRequest, { label: 'Account passkey', user_verification: 'required' });
      replace(passkey, notice('success', 'Passkey registered. You can use it to confirm sensitive account changes.'));
      replace(skip);
    } catch (error) {
      replace(passkey, setupError(error));
      add.disabled = false;
    }
  } }, 'Register a passkey');
  const make = h('button', { type: 'button', id: 'make-codes', onclick: async () => {
    make.disabled = true;
    try {
      const sheet = await setupRequest('/api/v1/settings/recovery-codes');
      const text = `devicebasedauth.org recovery sheet\nAccount: ${sheet.account}\n\n${sheet.codes.join('\n')}\n\nEach code works once, at ${location.origin}/recover.html\n`;
      const download = h('a', { href: `data:text/plain;charset=utf-8,${encodeURIComponent(text)}`, download: 'devicebasedauth-recovery.txt' }, 'Download the sheet');
      replace(codes, notice('warn', h('strong', {}, 'Keep these somewhere safe, away from this browser. '), 'They are shown once.'), h('pre', { class: 'secret', id: 'recovery-sheet' }, text), download);
      replace(skip);
    } catch (error) { replace(codes, setupError(error)); make.disabled = false; }
  } }, 'Make recovery codes');
  const accept = h('button', { type: 'button', class: 'link', onclick: async () => {
    accept.disabled = true;
    try {
      await setupRequest('/api/v1/account/recovery', { body: { acknowledge_no_recovery: true } });
      replace(skip, notice('warn', 'If you lose this browser before setting up recovery, you lose access to this account and its balance. After the first ten minutes, even this browser cannot change its security settings or add a passkey that works at once: a new passkey then waits 72 hours.'));
    } catch (error) {
      replace(skip, accept, skipHelp, setupError(error));
      accept.disabled = false;
    }
  } }, 'Accept having no way back');
  const skipHelp = h('span', { class: 'hint hint-line' }, 'Only for an account you can afford to lose: records that you choose no way back in. If you lose this browser or clear its data, the account and its balance are gone for good. Even if you keep it, after ten minutes it cannot make API keys, recovery codes or other sensitive changes until you add a passkey, which then takes 72 hours to start. The dashboard stops warning you about it.');
  describe(accept, skipHelp);
  replace(skip, accept, skipHelp);
  replace(root,
    notice('success', h('strong', {}, 'Your account is ready. '), 'Its id is ', h('span', { class: 'mono', id: 'signup-account' }, account), '.'),
    h('h2', {}, 'Set up a passkey and save recovery codes'),
    h('p', {}, 'You have ten minutes from completing signup; a passkey added later takes 72 hours to start. Register a passkey now so you can confirm account changes later, and save recovery codes away from this browser in case you lose the passkey.'),
    h('div', { class: 'actions' }, withHelp(add, 'Your browser or phone asks you to make a passkey, or to use a security key. It then confirms it is you before sensitive account changes, and can let a new browser in if you lose this one.')), passkey,
    h('div', { class: 'actions' }, withHelp(make, 'Shows 10 one-time codes with your account id, once. Save or print them away from this browser: with the account id, each code lets one new browser into the account on the recovery page. Making codes again later replaces these.')), codes,
    mails ? h('p', { class: 'small' }, 'You can also ', h('a', { href: '/app.html#account' }, 'verify a recovery email on the Account page'), '.') : null,
    skip,
    h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html', id: 'open-dashboard' }, 'Open the dashboard')));
}

async function start() {
  try {
    mails = (await getConfig().catch(() => ({}))).security_email === true;
    dba = await joiningSlot();
    await dba.ready();
    if (dba.pending?.kind === 'signup') return paying();
    const [account] = await deviceAccounts();
    if (account) {
      const another = h('button', { type: 'button', class: 'secondary', id: 'sign-up-another', onclick: () => form().catch(error => replace(root, errorNotice(error))) }, 'Create another account');
      return replace(root, notice('info', 'This browser is already signed in to an account, ', h('span', { class: 'mono' }, account), '. '), h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html' }, 'Open the dashboard'),
        withHelp(another, 'Only if you want a second account, with its own balance, devices and sites: accounts cannot be merged later. This browser stays signed in to the first one too.')));
    }
    await form();
  } catch (error) { replace(root, errorNotice(error)); }
}

start();

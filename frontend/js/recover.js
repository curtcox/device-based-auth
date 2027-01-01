/**
 * Get back into an account after losing every device (task B9, done/clerk_free_accounts.md
 * §3.5): this browser gets a new key in a slot of its own, and a recovery code, a
 * passkey or another of the owner's devices, or the verified email address lets it in. A waiting
 * recovery (a gate's answer, or the email's wait) is kept with the key, so this page picks it up
 * again on the next visit.
 */
import { h, $, replace, notice } from './html.js';
import { labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';
import { deviceAccounts, getConfig, joiningSlot, settleDevice } from './auth.js';
import { deviceName } from './device-name.js';
import { onAnotherDevice } from './passkey-elsewhere.js';

const root = $('#recover-root');
/** The slot this recovery waits in, then the browser's device for the account. */
let dba = null;
const when = at => new Date(at).toLocaleString();

/** One way in: a titled form that starts a recovery with `fields`; submitting it calls `run(form)`. */
function method({ id, title, intro, fields, label, help, run }) {
  const out = h('div', {});
  const form = h('form', { class: 'stack', id }, ...fields, h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, label), help)), out);
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const button = form.querySelector('button[type=submit]'); button.disabled = true;
    try { await run(form); } catch (error) { replace(out, errorNotice(error)); button.disabled = false; }
  });
  return h('section', { class: 'panel' }, h('h2', {}, title), h('p', { class: 'muted' }, intro), form);
}

/** Spaces around a pasted id are allowed here, and trimmed before it is sent. */
const accountField = () => labeled('Account id', h('input', { name: 'account', required: true, autocomplete: 'username', placeholder: 'acct_… (on your recovery sheet and the Account page)', pattern: '\\s*[A-Za-z0-9_\\-]{1,128}\\s*' }),
  'Your account\'s id, starting acct_. It is printed on your recovery sheet and shown on the dashboard\'s Account page.');
/** Nobody names it on the way in, so it says how and when it came. */
const device = () => ({ name: `${deviceName()}, recovered ${new Date().toISOString().slice(0, 10)}` });

async function choose() {
  // Someone who signs in with Google or GitHub has lost nothing with their devices. Offered only
  // where the server has that sign-in, and the email way unless the server says it sends none; a
  // configuration that cannot be read hides no other way.
  const { clerk_publishable_key: signIn, security_email: mails = true } = await getConfig().catch(() => ({}));
  const [here] = await deviceAccounts();
  replace(root,
    here ? notice('info', h('span', { id: 'recover-beside' }, 'This browser is already signed in to account ', h('span', { class: 'mono' }, here), '. Recovering another one here adds it; you stay signed in to this one too.')) : null,
    signIn ? h('section', { class: 'panel', id: 'recover-sign-in' }, h('h2', {}, 'With Google or GitHub'),
      h('p', { class: 'muted' }, 'If you sign in to your account with Google or GitHub, or linked one of them to it, you need nothing from this page: sign in on the dashboard, then revoke the devices you lost.'),
      h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html' }, 'Open the dashboard to sign in'))) : null,
    method({ id: 'recover-code', title: 'With a recovery code', intro: 'Each code on your recovery sheet works once.',
      fields: [accountField(), labeled('Recovery code', h('input', { name: 'code', required: true, autocomplete: 'off', placeholder: 'XXXX-XXXX-XXXX' }), 'One code from your recovery sheet that you have not used yet. After 5 wrong codes the account refuses codes for up to 15 minutes.')], label: 'Recover',
      help: 'Uses up this code for good and makes this browser a device on the account at once, free. Your account is told. It does not revoke your lost devices: do that once you are in.',
      run: async form => { await dba.recover({ account: form.elements.account.value.trim(), code: form.elements.code.value.trim(), device: device(), replace: true }); await done(); } }),
    method({ id: 'recover-gate', title: 'With a passkey or another device', intro: 'A passkey, security key or another of your devices you added as a gate approves this browser, typing the number shown here.',
      fields: [accountField()], label: 'Ask for approval',
      help: 'Asks every passkey, security key and device gate on the account to let this browser in. One of them must approve within 10 minutes, typing the number this page then shows. At most 3 such requests an hour per account.',
      run: async form => { await dba.recover({ account: form.elements.account.value.trim(), via: 'gate', device: device(), replace: true }); waiting(); } }),
    mails ? method({ id: 'recover-email', title: 'By email', intro: 'If your account verified this address, we email it a link. Once the link is used, this browser gets in after 72 hours unless one of your signed-in devices cancels it.',
      fields: [labeled('Email address', h('input', { name: 'email', type: 'email', required: true, autocomplete: 'email' }), 'The address your account verified for security email. This page answers the same whether or not an account uses it.')], label: 'Email me a link',
      help: 'Emails a link to that address if an account verified it; the link works for an hour. Once it is used, this browser waits 72 hours before it gets in, and any of your signed-in devices can cancel in that time. Use it when you have no code or gate.',
      run: async form => { await dba.recover({ email: form.elements.email.value.trim(), via: 'email', device: device(), replace: true }); waiting(); } }) : null,
    h('p', { class: 'muted small' }, `No way back in? Without ${mails ? 'codes, a gate or a verified address' : 'codes or a gate'} the account cannot be recovered. `, h('a', { href: '/signup.html' }, 'Create a new account'), '.'));
}

/** A recovery waits for a gate or for the email's wait to end. */
async function waiting() {
  const pending = dba.pending;
  const status = h('p', { id: 'recover-status' });
  const byEmail = pending.kind === 'recover-email';
  replace(root,
    byEmail
      ? notice('info', 'If that address belongs to an account, a link is on its way. After the link is used, this browser gets in after 72 hours; you can close this page and come back.')
      : [h('p', {}, 'Number ', h('strong', { class: 'mono', id: 'recover-number' }, pending.number), ' — type it wherever you approve.'),
        pending.approve_url ? [h('p', {}, h('a', { href: pending.approve_url, target: '_blank', rel: 'noopener' }, 'Approve with a passkey or security key'), ' (opens the approval page).'), onAnotherDevice(pending.approve_url, pending.number)] : null,
        h('p', {}, 'Or approve on another of your devices.')],
    status,
    h('p', { class: 'muted small' }, withHelp(h('button', { type: 'button', class: 'link', onclick: async () => { await dba.forget(); await choose(); } }, 'Try another way'),
      'Stops waiting: this browser forgets the new key this recovery is for, so an approval or emailed link given for it will no longer let this browser in. Then pick a way again.')));
  const onPending = answer => replace(status, answer.stage === 'waiting' ? `The link was used. This browser gets in at ${when(answer.ready_at)}.` : byEmail ? 'Waiting for the emailed link to be used…' : 'Waiting for approval…');
  onPending({});
  try { await dba.finish({ timeoutMs: byEmail ? 12 * 3600000 : 15 * 60000, onPending }); await done(); }
  catch (error) { replace(status, errorNotice(error)); }
}

async function done() {
  dba = await settleDevice(dba);
  replace(root,
    notice('success', h('strong', {}, 'You are back in. '), 'This browser is now a device on account ', h('span', { class: 'mono', id: 'recovered-account' }, dba.payload.acct), '.'),
    h('p', {}, 'During the next ten minutes, you can register a passkey and save new recovery codes on the Gates page. Revoke any devices you lost.'),
    h('div', { class: 'actions' }, h('a', { class: 'button', href: '/app.html#gates' }, 'Open Gates'), h('a', { class: 'button secondary', href: '/app.html#account' }, 'Account page'), h('a', { class: 'button secondary', href: '/app.html#devices' }, 'Revoke lost devices')));
}

async function start() {
  try {
    dba = await joiningSlot();
    await dba.ready();
    if (dba.pending?.kind?.startsWith('recover-')) return waiting();
    await choose();
  } catch (error) { replace(root, errorNotice(error)); }
}

start();

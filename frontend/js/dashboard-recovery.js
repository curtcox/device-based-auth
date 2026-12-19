/**
 * The Account page's security email and recovery sections (task S8, B9;
 * done/clerk_free_accounts.md §3.5, §3.7): the address security email goes to (from the sign-in
 * provider, or verified here), how the owner could get back in after losing every device, and
 * email recoveries waiting, which any signed-in browser or device may cancel.
 */
import { api } from './api.js';
import { h, replace, money, date, notice, table, field } from './html.js';
import { state, flash, errorBox, confirmButton, busy, render } from './dashboard.js';
import { clerkTokenForLinking } from './auth.js';
import { labeled, withHelp, hint, describe } from './help.js';

const EMAIL_LEVELS = [
  ['all', 'Everything: takeover-sensitive events at once, other issuances in an hourly digest'],
  ['sensitive', 'Takeover-sensitive events only'],
  ['off', 'None']
];

/** Ask for a verification link to `address`. */
function addressForm(current) {
  const form = h('form', { class: 'row', id: 'email-address-form' },
    labeled(current ? 'Use another address' : 'Email address', h('input', { name: 'email', type: 'email', autocomplete: 'email', required: true, maxlength: 254 }),
      current ? 'To move security email to a different address. The current one keeps getting it until you open the link we send.' : 'Where security email should go. Once verified, it can also recover the account if you lose every device.'),
    h('div', {}, withHelp(h('button', { type: 'submit' }, 'Send a link'),
      `Emails a link to that address for ${money(state.config.prices.notice)}. Nothing changes until you open it, within an hour. It needs a recent sign-in.`)));
  const out = h('div', {});
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api('/api/v1/account/email', { method: 'POST', body: { email: field(form, 'email') } });
        replace(out, notice('success', `We emailed a link to ${field(form, 'email')}. Open it within an hour to start using that address (${money(state.config.prices.notice)}).`));
      } catch (error) { replace(out, errorBox(error)); }
    });
  });
  return [form, out];
}

/** Security email: where it goes, how much of it, and changing or removing the address. */
export function emailSection(settings, a) {
  const intro = h('p', { class: 'muted' }, `An email when something that could hand your account to someone else happens (credentials that can act on your account, API keys, enrollment tokens, gates, recovery codes, raised limits) and, if you like, one digest an hour of other issuances. Each email costs ${money(state.config.prices.notice)}, charged when it is queued; with too little balance none is sent. An address verified here can also recover the account.`);
  if (!state.config.security_email) return [intro, h('p', { class: 'muted' }, 'Security email is not configured on this server.')];
  const address = a.security_email_address;
  const pending = a.security_email_pending ? h('p', { class: 'muted', id: 'security-email-pending' }, `Waiting for you to open the link sent to ${a.security_email_pending}.`) : null;
  if (!address) return [intro, h('p', { class: 'muted' }, 'No security email is sent: there is no address yet.'), pending, ...addressForm(false)];
  const form = h('form', { class: 'stack', id: 'email-form' },
    h('p', {}, 'Sent to ', h('strong', { id: 'security-email-address' }, address), h('span', { class: 'muted small' }, a.security_email_source === 'verified' ? ' (verified here; it can recover the account)' : ' (your sign-in’s primary address)')),
    labeled('Security emails', h('select', { name: 'level' }, EMAIL_LEVELS.map(([value, label]) => h('option', { value, selected: settings.security_email === value }, label))),
      'How much to send. Takeover-sensitive events are the ones that could hand your account to someone else; each email is charged.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save'), 'Saves the level. Turning email down needs a recent sign-in.'),
      confirmButton('Remove address', `Stop sending security email to ${address}${a.security_email_source === 'verified' ? ' and stop it recovering the account' : ''}?`, async () => { await api('/api/v1/account/email', { method: 'DELETE' }); flash('success', 'Address removed.'); await render(); },
        { help: `Stops all security email${a.security_email_source === 'verified' ? ', and the address can no longer recover the account' : ''}. It needs a recent sign-in. To use an address again, verify it again.` })));
  const out = h('div', {});
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const saved = await api('/api/v1/account/settings', { method: 'PATCH', body: { security_email: field(form, 'level') } });
        replace(out, notice('success', saved.security_email === 'off' ? 'Saved. A last email says they were turned off.' : 'Saved.'));
      } catch (error) { replace(out, errorBox(error)); }
    });
  });
  return [intro, form, h('p', { class: 'muted small' }, 'Turning emails down or removing the address needs a recent sign-in, since it is what a thief would do first.'), out, pending, ...addressForm(true)];
}

/** Getting back in after losing every device, and email recoveries waiting to be cancelled. */
export function recoverySection(r) {
  const cancelHelp = h('p', { class: 'small' }, hint(h('strong', {}, 'Cancel'), ': stops that recovery, so the device asking for it does not get into your account. Use it whenever you did not ask for it yourself.'));
  const waiting = r.pending_email_recoveries.length
    ? notice('warn', h('strong', {}, 'Recovery by email in progress. '), 'If this is not you, cancel it.',
      cancelHelp,
      table(['Device', 'Asked', 'Gets in', ''], r.pending_email_recoveries.map(e => [e.device_name, date(e.requested_at), e.ready_at ? date(e.ready_at) : 'after the emailed link is used',
        confirmButton('Cancel', `Cancel the recovery onto “${e.device_name}”?`, async () => { await api('/api/v1/account/recovery', { method: 'POST', body: { cancel_email_recovery: e.id } }); flash('success', 'Recovery cancelled.'); await render(); }, { describedBy: cancelHelp })])))
    : null;
  const ways = [
    r.recovery_codes_left ? `${r.recovery_codes_left} recovery code${r.recovery_codes_left === 1 ? '' : 's'}` : null,
    ...r.recovery_gates.map(g => `${g.kind === 'webauthn' ? 'passkey or security key' : 'device'} “${g.label}”`),
    r.recovery_email ? `email to ${r.recovery_email}` : null
  ].filter(Boolean);
  const acceptHelp = hint('“Accept that” records that you accept losing the account if you lose every device, and hides this warning. It changes nothing else.');
  const risk = r.at_risk
    ? notice('error', h('strong', {}, 'No way back in. '), 'If you lose every signed-in device, you lose this account and its balance. Make recovery codes or add a passkey on the Gates page, verify an email address above, or ',
      describe(h('button', { type: 'button', class: 'link', id: 'accept-no-recovery', onclick: async () => { await api('/api/v1/account/recovery', { method: 'POST', body: { acknowledge_no_recovery: true } }); await render(); } }, 'accept that'), acceptHelp), '.', h('br'), acceptHelp)
    : null;
  return [waiting, risk, h('p', { id: 'recovery-ways' }, ways.length ? `You can get back in with: ${ways.join('; ')}.` : 'You accepted having no way back in.')];
}

/**
 * A password (Clerk) sign-in for an account made without one, or unlinking it (task B9,
 * done/clerk_free_accounts.md §3.6). An account Clerk made opens with its own sign-in already.
 */
export function signInSection(a) {
  const out = h('div', {});
  if (a.clerk_linked) {
    return [h('p', { id: 'clerk-link-state' }, 'A password sign-in (Clerk) also opens this account.'),
      confirmButton('Unlink', 'Stop the password sign-in opening this account? You need another way in: a dashboard device, recovery codes, a passkey or a verified email address.', async () => {
        try { await api('/api/v1/account/clerk-link', { method: 'DELETE' }); flash('success', 'Unlinked.'); await render(); } catch (error) { replace(out, errorBox(error)); }
      }, { help: 'Stops the password sign-in opening this account. It needs a recent sign-in, and it is refused while nothing else (a dashboard device, recovery codes, a passkey or a verified email address) can get you in.' }), out];
  }
  if (a.created_via !== 'signup') return [h('p', { class: 'muted' }, 'This account opens with the sign-in it was created with.')];
  if (!state.config.clerk_publishable_key) return [h('p', { class: 'muted' }, 'This server has no password sign-in to add.')];
  const add = h('button', { type: 'button', id: 'clerk-link', onclick: async () => {
    add.disabled = true;
    try {
      const session_token = await clerkTokenForLinking();
      await api('/api/v1/account/clerk-link', { method: 'POST', body: { session_token } });
      flash('success', 'Linked: that sign-in now opens this account too.'); await render();
    } catch (error) { replace(out, errorBox(error)); add.disabled = false; }
  } }, 'Add a password sign-in');
  return [h('p', { class: 'muted' }, 'This account opens only with its devices. You can add a password sign-in (with Google, GitHub or an email address) as another way in. Adding it needs a recent sign-in.'),
    withHelp(add, 'Opens the password sign-in, then links the account you sign in with so it opens this one too. A security notice announces it.'), out];
}

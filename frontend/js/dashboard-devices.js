/**
 * Dashboard pages that revoke many credentials at once: devices (every credential of one key) and
 * the panic button (every credential on the account, or every one for one audience). Their
 * consequences follow op_revoke in src/durable-objects/account/credentials.js.
 */
import { api } from './api.js';
import { authMode, currentDevice } from './auth.js';
import { h, replace, date, badge, notice, table, field, describeKey } from './html.js';
import { addDevice } from './pair-add.js';
import { enc, flash, errorBox, confirmButton, busy, render, reveal } from './dashboard.js';
import { pageIntro, labeled, withHelp, hint } from './help.js';

// ---------------------------------------------------------------------------------------------
// Devices

/** "Add a device": press, then either screen shows the code and the other reads it (spec/pairing.md). */
function addDeviceSection() {
  const box = h('div', { class: 'stack' });
  replace(box, h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', id: 'add-device', onclick: () => addDevice(box) }, 'Add a device'),
    'Signs a phone or another computer in to this account: point one at the other\'s screen, then approve it here. If that device is signed in too, you first see whether both are in the same account. Free.')),
    h('p', { class: 'small' }, 'Not sure that two devices are in the same account? Press Add a device on this one and read its code with the other. Is this browser the one in the wrong account? ', h('a', { href: '/pair.html#move', id: 'move-browser' }, 'Move it to the account of another device'), '.'));
  return h('section', { class: 'panel', id: 'add-device-section' }, h('h2', {}, 'Add a device'), box);
}

/** Page #devices: enrolled devices, each revocable with all its credentials. */
export async function devices() {
  const data = await api('/api/v1/devices');
  const mine = currentDevice()?.payload?.sub;
  const revokeHelp = hint(h('strong', {}, 'Revoke device'), ': revokes every credential bound to that device\'s key, and any it delegated, so it stops working on every site within about a minute. A site you signed in to from it with this account may stay signed in there until that site ends its session: sign out at the site too. ',
    'If the device is one of your gates, it can no longer approve anything. Its key stays blocked: a new credential for it needs you, signed in within the last few minutes, to approve it again. ',
    'If it gets this account\'s security notices, they stop, and every browser that gets them is told, this device included. ',
    mine ? 'Revoking the device this browser signs in with signs you out here. ' : '', 'Free, and it cannot be undone.');
  const rows = data.items.map(d => {
    const active = d.credentials.filter(c => c.state === 'active').length;
    return [
      [h('strong', {}, d.name || 'Unnamed device'), d.id === mine ? [' ', badge('active', 'this browser')] : null, h('div', { class: 'muted small' }, `${d.kind || 'other'} · ${describeKey(d)}`)],
      [h('div', { class: 'mono small' }, d.id), h('div', { class: 'mono small muted', title: 'Key thumbprint' }, d.jkt)],
      [`${active} active of ${d.credentials.length}`, h('div', { class: 'small' }, d.credentials.map((c, i) => [i ? ', ' : '', h('a', { href: `#credential/${enc(c.cid)}` }, c.cid)]))],
      date(d.created_at),
      d.revoked_at ? badge('revoked') : confirmButton('Revoke device', `Revoke every credential of “${d.name || 'Unnamed device'}”?`, async () => {
        const result = await api(`/api/v1/devices/${enc(d.id)}/revoke`, { method: 'POST', body: {} });
        flash('success', `Revoked the device and ${result.count} credential${result.count === 1 ? '' : 's'}.`);
        await render();
      }, { confirmLabel: 'Yes, revoke all', describedBy: revokeHelp })
    ];
  });
  return [
    h('h1', {}, 'Devices'),
    pageIntro({
      what: 'Every device key that holds or held credentials on this account. Revoke a device to stop all of its credentials at once.',
      why: 'Come here when a device is lost, sold or compromised, or when you do not recognize one: one click covers every credential bound to its key, so you need not find them one by one.',
      more: [
        'A device is one key pair, made on the device itself; its private key never leaves it. "Key" says how well the key is protected (for example a browser key that cannot be exported, or a hardware key). Select a credential id to see what that credential allows.',
        h('p', {}, 'To stop just one credential of a device, revoke it on its own page instead. Read more in ', h('a', { href: '/docs/concepts/device.html' }, 'Device'), ' and ', h('a', { href: '/docs/concepts/revocation.html' }, 'Revocation'), '.')
      ]
    }),
    addDeviceSection(),
    rows.length ? [h('p', { class: 'small' }, revokeHelp), table(['Device', 'Id and key', 'Credentials', 'First seen', ''], rows)] : h('p', { class: 'muted' }, 'No devices yet.')
  ];
}

// ---------------------------------------------------------------------------------------------
// Panic button

/** Page #panic: revoke every credential on the account, or every one for one audience. */
export async function panic() {
  const button = h('button', { type: 'submit', class: 'danger', disabled: true, id: 'panic-button' }, 'Revoke everything');
  const form = h('form', { class: 'stack', id: 'panic-form' },
    labeled('Only for one audience (optional)', h('input', { name: 'audience', placeholder: 'leave empty for every audience' }),
      'A site name, like hashbin.org, to revoke only the credentials that include it. A credential that also covers other sites stops working on those too. Leave empty to revoke everything.'),
    labeled('Type revoke-all to confirm', h('input', { name: 'confirm', autocomplete: 'off', required: true, spellcheck: 'false' }),
      'Type revoke-all exactly. The button stays disabled until you do, so it cannot be pressed by accident.'),
    withHelp(button, 'Revokes them now. There is no second question, it is free, and it cannot be undone.'));
  const out = h('div', {});
  form.elements.confirm.addEventListener('input', () => { button.disabled = form.elements.confirm.value.trim() !== 'revoke-all'; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (field(form, 'confirm') !== 'revoke-all') return;
    busy(form, async () => {
      const audience = field(form, 'audience');
      try {
        const result = await api('/api/v1/revoke-all', { method: 'POST', body: { confirm: 'revoke-all', ...(audience ? { audience } : {}) } });
        reveal(out, notice('success', `Revoked ${result.count} credential${result.count === 1 ? '' : 's'}. Online checks refuse them now; offline verifiers within about a minute plus their cache time.`));
        form.reset(); button.disabled = true;
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [
    h('h1', {}, 'Revoke everything'),
    pageIntro({
      what: 'Revoke every credential on this account at once, or every credential for one site.',
      why: 'This is for emergencies: a lost or stolen device, a leaked key, or activity you do not recognize. It is faster than revoking devices one by one, and it always works, even while a sign-in gate holds your dashboard.',
      more: [
        'Online checks refuse revoked credentials at once. Sites that verify offline read the public status list, which they may cache for about a minute. Sites with a revocation webhook are told straight away.',
        h('p', {}, 'To stop only one device, use the ', h('a', { href: '#devices' }, 'Devices'), ' page; to stop one credential, open it from ', h('a', { href: '#credentials' }, 'Credentials'), '. Read more in ', h('a', { href: '/docs/concepts/revocation.html' }, 'Revocation'), '.')
      ]
    }),
    h('div', { class: 'panel danger-zone' },
      h('p', {}, 'Lost a laptop? Leaked a key? This revokes every credential on the account (or every credential for one audience) at once. Revocation is free and cannot be undone; devices must enroll again.'),
      h('p', { id: 'panic-consequences' }, h('strong', {}, 'What stops working: '),
        'every device credential, the credentials they delegated, agent keys, AI clients you connected (they must be connected again), and the records behind balance sharing and site events. Devices you use as gates cannot approve anything until they have a credential again, so keep a recovery code, passkey or authenticator app to get back in.'),
      h('p', {}, h('strong', {}, 'What keeps working: '),
        'account API keys, enrollment tokens and your Google, GitHub or local sign-in. Revoke API keys and enrollment tokens on their own pages if they may have leaked too.'),
      authMode() === 'device' ? notice('warn', 'This browser is signed in with a device credential, which will be revoked too. You will need to sign in again.') : null,
      form, out)
  ];
}

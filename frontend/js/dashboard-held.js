/**
 * Linked devices page (spec/home-links.md, todo/device_principals.md DP1): what devices linked to
 * this account hold from other accounts, with a way to give each up; home rules saying which of
 * them may accept which sites from others; and invitations, which pin this account as the only
 * approver of exactly what it offers. Linking is the device's choice: unlinked devices are not here.
 */
import { api } from './api.js';
import { h, date, copyButton, table, field, splitList, money } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render, state, reveal } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';

const mono = text => h('span', { class: 'mono small' }, text);

function heldTable(items) {
  if (!items.length) return h('p', { class: 'muted', id: 'held-list' }, 'None of your linked devices holds anything from another account.');
  return table(['Device', 'From account', 'Sites', 'Actions', 'Expires', ''], items.map(item => [
    [item.name || 'Unnamed device', h('br'), mono(item.dk)],
    mono(item.acct), item.aud.join(', '), item.actions.join(', '), date(item.exp, true),
    confirmButton('Give up', `Revoke this credential ${item.acct} issued to ${item.name || 'the device'}?`, async () => {
      await api(`/api/v1/held/${enc(item.acct)}/${enc(item.cid)}`, { method: 'DELETE' });
      flash('success', `${item.name || 'The device'} gave up its credential from ${item.acct}.`);
      await render();
    }, { help: [h('strong', {}, 'Cannot be undone. '), 'Revokes the credential in the account that issued it: the device loses that access everywhere at once, and only that account can grant it again.'] })
  ]), { id: 'held-list' });
}

function rulesTable(items) {
  if (!items.length) return h('p', { class: 'muted', id: 'home-rules' }, 'No home rules: any linked device may accept any site from other accounts.');
  return table(['Site', 'Actions', 'Devices allowed', ''], items.map(rule => [
    rule.audience, rule.actions ? rule.actions.join(', ') : 'All of its actions',
    rule.devices.length ? rule.devices.map(dk => h('div', {}, mono(dk))) : 'None',
    confirmButton('Remove', `Remove the home rule for ${rule.audience}?`, async () => {
      await api(`/api/v1/home-rules/${enc(rule.audience)}`, { method: 'DELETE' });
      flash('success', `Removed the home rule for ${rule.audience}.`);
      await render();
    }, { help: 'Any of your linked devices may then accept this site from other accounts again. Credentials the rule already revoked stay revoked.' })
  ]), { id: 'home-rules' });
}

function ruleForm() {
  const result = h('div', { id: 'home-rule-result' });
  const form = h('form', { class: 'stack', id: 'home-rule-form' },
    labeled('Site', h('input', { name: 'audience', placeholder: 'portal.example.com', required: true }), 'The site (audience) the rule is for. Saving a rule for a site that has one replaces it.'),
    labeled('Allowed devices', h('textarea', { name: 'devices', rows: 3, spellcheck: 'false', placeholder: 'dk_…' }),
      'Device key ids (dk_…), one per line or comma-separated: the linked devices that may accept this site from other accounts. Each credential page shows its device key id, and so does the list above. Empty allows none.'),
    labeled('Only these actions', h('input', { name: 'actions', placeholder: 'portal:sign-in' }), 'Optional, comma-separated: the rule then covers only credentials granting one of these actions. Empty covers any credential naming the site.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Save rule for ${money(state.config.prices.trust_change)}`),
      'Saves the rule. Linked devices not listed are refused such credentials from now on, and those they already hold are revoked in the accounts that issued them.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const actions = splitList(field(form, 'actions'));
        const saved = await api(`/api/v1/home-rules/${enc(field(form, 'audience').trim())}`, { method: 'PUT', body: { devices: splitList(field(form, 'devices')), ...(actions.length ? { actions } : {}) } });
        flash('success', `Saved the home rule for ${saved.rule.audience}${saved.revoked.length ? `; revoked ${saved.revoked.length} credential(s) it refuses` : ''} (${money(saved.cost_microdollars)}).`);
        await render();
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return [result, form];
}

function invitationForm() {
  const result = h('div', { id: 'invitation-result' });
  const form = h('form', { class: 'stack', id: 'invitation-form' },
    labeled('Sites', h('input', { name: 'aud', placeholder: 'menu.example.com', required: true }), 'Comma-separated sites (audiences) the invited device asks for.'),
    labeled('Actions', h('input', { name: 'actions', placeholder: 'menu:show', required: true }), 'Comma-separated actions to offer, each in one of those sites\' namespaces.'),
    labeled('Valid for days', h('input', { name: 'days', type: 'number', min: 1, max: 30, value: 7 }), 'How long the invitation can be used to start an enrollment (1–30 days). Each enrollment still waits for your approval.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Make invitation'),
      'Makes a signed invitation to send to the device\'s operator. Free; nothing is stored, and nothing is granted until you approve the enrollment it starts.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const made = await api('/api/v1/invitations', { method: 'POST', body: { aud: splitList(field(form, 'aud')), grants: [{ actions: splitList(field(form, 'actions')) }], expires_in_seconds: Number(field(form, 'days')) * 86400 } });
        const command = `dba enroll --invitation ${made.invitation}`;
        reveal(result, h('div', { class: 'notice' },
          h('p', {}, `Invitation for ${made.aud.join(', ')}, usable until ${date(made.expires_at, true)}. The device enrolls with it, and only this account can approve:`),
          h('div', { class: 'actions' }, h('code', { class: 'small', id: 'invitation-command' }, command), withHelp(copyButton('Copy command', () => command, { id: 'copy-invitation' }), 'Copies the command the device\'s operator runs; apps send the invitation as their enrollment request\'s invitation.'))));
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return [result, form];
}

/** The page (#held). */
export async function heldView() {
  const [held, rules] = await Promise.all([api('/api/v1/held'), api('/api/v1/home-rules')]);
  return [
    h('h1', { id: 'held' }, 'Linked devices'),
    pageIntro({
      what: 'See what devices linked to this account hold from other accounts, make one give a credential up, limit which of them may accept which sites from others, and invite a device to ask you for access.',
      why: 'Come here when someone else grants your devices access (a portal you sign in to, a colleague\'s service), to keep that to the devices you choose, or to let a device you do not own ask you for exactly what you offer.',
      more: h('p', {}, 'A device appears here only if it linked this account as its home when it enrolled elsewhere; devices need no owner. ', h('a', { href: '/docs/concepts/device.html' }, 'Devices'), '.')
    }),
    h('h2', {}, 'Held from other accounts'),
    heldTable(held.items),
    h('h2', {}, 'Home rules'),
    rulesTable(rules.items),
    ruleForm(),
    h('h2', {}, 'Invite a device'),
    invitationForm()
  ];
}

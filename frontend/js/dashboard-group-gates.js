/**
 * Dashboard parts for group gates (task B17 VX7, todo/group_gate.md): the Group invites section
 * of the Approvals page (requests from other accounts' group gates naming a group you are in) and
 * the form that adds a group gate on the Gates page. Every field of an invite is another
 * account's text: h() sets it as text, never as HTML.
 */
import { api } from './api.js';
import { h, replace, relative, table, field } from './html.js';
import { enc, flash, flashError, errorBox, busy, render, confirmButton } from './dashboard.js';

const SIGN_IN_LIKE = ['sign_in', 'dashboard', 'settings', 'reverify', 'recover'];
const PROVIDERS = { github: 'GitHub', entra: 'Microsoft Entra', google: 'Google' };
const who = a => `${{ github: 'GitHub', microsoft: 'Microsoft', google: 'Google' }[a?.provider] ?? a?.provider} ${a?.display?.login ?? a?.display?.upn ?? a?.display?.email ?? a?.subject}`;

/** The Group invites section: listed, answered (with the number for sign-ins), muted; on or off. */
export function groupInvitesSection(current) {
  const box = h('div', { id: 'group-invites' });
  const load = async () => {
    let data;
    try { data = await api('/api/v1/group-invites'); } catch (error) { replace(box, errorBox(error)); return; }
    if (!current()) return;
    const toggle = h('button', { type: 'button', class: 'secondary small', onclick: async () => {
      try { await api('/api/v1/group-invites/settings', { method: 'POST', body: { enabled: !data.enabled } }); } catch (error) { flash('error', error.message); }
      await load();
    } }, data.enabled ? 'Turn group invites off' : 'Turn group invites on');
    const answer = async (invite, decision) => {
      let number;
      if (decision === 'allow' && SIGN_IN_LIKE.includes(invite.purpose)) {
        number = window.prompt('Type the two-digit number shown where the sign-in waits (ask the person signing in).');
        if (!number) return;
      }
      try {
        const r = await api(`/api/v1/group-invites/${enc(invite.id)}/answer`, { method: 'POST', body: { decision, ...(number ? { number } : {}) } });
        flash('success', decision === 'deny' ? 'Denied.' : r.status === 'allowed' ? 'Approved: that was the last approval needed.' : 'Approval recorded; remaining approvals and mandatory waits still apply.');
      } catch (error) { flash('error', error.message); }
      await load();
    };
    const rows = data.items.map(i => [
      [h('strong', {}, who(i.asker)), h('div', { class: 'small muted' }, `for “${i.label}” · ${i.n} must approve`)],
      [h('span', { class: 'mono' }, i.action), h('div', { class: 'small muted' }, `on ${i.audience}${i.resource ? ` · resource ${i.resource}` : ''}${i.device_name ? ` · from ${i.device_name}` : ''}`)],
      relative(Math.floor(i.deadline / 1000)),
      i.answered ? h('div', {}, h('span', { class: 'muted small' }, i.answered.decision === 'allow' ? 'You approved' : 'You denied'),
        i.answered.decision === 'allow' && i.not_before > Date.now() ? h('button', { type: 'button', class: 'secondary small', onclick: () => answer(i, 'deny') }, 'Deny during the wait') : null) : h('div', { class: 'actions' },
        h('button', { type: 'button', class: 'small', onclick: () => answer(i, 'allow') }, 'Approve'),
        h('button', { type: 'button', class: 'secondary small', onclick: () => answer(i, 'deny') }, 'Deny'),
        confirmButton('Mute', `Stop all invites from ${who(i.asker)}?`, async () => { await api(`/api/v1/group-invites/${enc(i.id)}/mute`, { method: 'POST' }); await load(); }, { confirmLabel: 'Yes, mute' }))
    ]);
    replace(box,
      h('p', { class: 'muted small' }, data.enabled ? 'Other accounts\' group gates ask the members of a group you are in. Any member\'s deny refuses the request.' : 'Group invites are off: nobody\'s group gate asks you.', ' ', toggle),
      rows.length ? table(['Asked by', 'Wants to', 'Until', ''], rows) : h('p', { class: 'muted' }, 'No group invites are waiting.'),
      data.muted.length ? h('div', { class: 'small' }, h('strong', {}, 'Muted: '), data.muted.map(m => h('span', {}, who(m.asker), ' ', h('button', { type: 'button', class: 'secondary small', onclick: async () => { await api(`/api/v1/group-invites/mutes/${enc(m.id)}`, { method: 'DELETE' }); await load(); } }, 'Unmute'), ' '))) : null);
  };
  return { box, load };
}

/** The "Members of a group" gate form: the organisation and group come from your own memberships. */
export async function groupGateForm() {
  let memberships = [];
  try { memberships = (await api('/api/v1/memberships')).items.filter(m => m.live && PROVIDERS[m.provider]); } catch { /* the form explains */ }
  const options = memberships.map(m => h('option', { value: JSON.stringify({ provider: m.provider, org: m.org, ...(m.group ? { group: m.group } : {}) }) }, `${PROVIDERS[m.provider]} ${m.org}${m.group ? ` · group ${m.group}` : ' · anyone in it'}`));
  const form = h('form', { class: 'stack', id: 'gate-group-form' },
    h('h3', {}, 'Members of a group'),
    h('p', { class: 'muted small' }, 'Members of a GitHub team, Entra group or Google group approve from their own devicebasedauth.org accounts. You can name only groups your linked accounts are in.'),
    h('label', {}, 'Label', h('input', { name: 'label', required: true, maxlength: 80, value: 'Release team' })),
    options.length ? h('label', {}, 'Group', h('select', { name: 'target', required: true }, options)) : h('p', { class: 'small muted' }, 'Link a GitHub, Microsoft or Google account that belongs to an organisation first.'),
    h('label', {}, 'Approvals needed', h('input', { name: 'n', type: 'number', min: 1, max: 5, value: 1, required: true })),
    h('label', {}, h('input', { name: 'include_owner', type: 'checkbox' }), ' Let me count as one of them'),
    h('div', { class: 'actions' }, h('button', { type: 'submit', disabled: !options.length }, 'Add group gate')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const g = await api('/api/v1/gates', { method: 'POST', body: { kind: 'group', label: field(form, 'label'), ...JSON.parse(field(form, 'target')), n: Number(field(form, 'n')), exclude_owner: !form.querySelector('[name=include_owner]').checked } });
        flash('success', `Added gate ${g.id}.`); await render();
      } catch (error) { flashError(error, () => form.requestSubmit()); }
    });
  });
  return form;
}

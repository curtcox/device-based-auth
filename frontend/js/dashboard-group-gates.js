/**
 * Dashboard parts for group gates (task B17 VX7, todo/group_gate.md): the Group invites section
 * of the Approvals page (requests from other accounts' group gates naming a group you are in) and
 * the form that adds a group gate on the Gates page. Every field of an invite is another
 * account's text: h() sets it as text, never as HTML.
 */
import { api } from './api.js';
import { h, either, replace, relative, table, field, usd } from './html.js';
import { enc, flash, flashError, errorBox, busy, render, confirmButton, state } from './dashboard.js';
import { labeled, checkLabel, withHelp, helpId, describe } from './help.js';
import { identityQuestions, isIdentity } from './dashboard-identity.js';

const SIGN_IN_LIKE = ['sign_in', 'dashboard', 'settings', 'reverify', 'recover'];
const PROVIDERS = { github: 'GitHub', entra: 'Microsoft Entra', google: 'Google' };
const GROUPS = { github: 'GitHub team', entra: 'Entra group', google: 'Google group' };
const who = a => `${{ github: 'GitHub', microsoft: 'Microsoft', google: 'Google' }[a?.provider] ?? a?.provider} ${a?.display?.login ?? a?.display?.upn ?? a?.display?.email ?? a?.subject}`;

/** What a request needs, before you answer it. */
const ruleOf = i => `${i.n}${i.of ? ` of the ${i.of} asked` : ''} must approve${i.owner_votes ? ' (the one who asks can be one of them)' : ''}${i.min_people ? `, at least ${i.min_people} of them people` : ''}; ${i.on_deny === 'vote' ? 'votes are counted' : 'one refusal stops it'}`;

/** The Group invites section: listed, answered (with the number for sign-ins), muted; on or off. `questions` is for identity gates, which ask something else. */
export function groupInvitesSection(current) {
  const box = h('div', { id: 'group-invites' });
  // Hints for the per-invite buttons, shared by every row.
  const item = (name, text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', text);
  const help = {
    approve: item('Approve', 'counts your approval toward the number the gate needs. For a sign-in you also type the two-digit number shown to the person signing in. Approve only if you know who is asking and why.'),
    deny: item('Deny', 'refuses the request outright where one refusal stops it, as the row says. Where votes are counted it is one vote against, and you cannot take it back.'),
    mute: item('Mute', 'drops this invite and every later one from that person (you are asked to confirm). Their request is not refused; it waits for other members or its timeout. Unmute them below at any time.'),
    wait: item('Deny during the wait', 'takes back your approval and refuses the request (or votes against it, where votes are counted), while its mandatory wait still runs.'),
    unmute: item('Unmute', 'lets that person\'s group gates ask you again.')
  };
  const questions = identityQuestions(() => load());
  const load = async () => {
    let data;
    try { data = await api('/api/v1/group-invites'); } catch (error) { replace(box, errorBox(error)); return; }
    if (!current()) return;
    questions.show(data.items.filter(isIdentity));
    const toggle = withHelp(h('button', { type: 'button', class: 'secondary small', onclick: async () => {
      try { await api('/api/v1/group-invites/settings', { method: 'POST', body: { enabled: !data.enabled } }); } catch (error) { flashError(error); }
      await load();
    } }, data.enabled ? 'Turn group invites off' : 'Turn group invites on'), data.enabled
      ? 'Stops other accounts\' group gates from asking you, and clears the invites waiting now. Turn it off if you get invites you do not want.'
      : 'Lets the group gates of other accounts ask you when they name a group you are in through a linked account.');
    const answer = async (invite, decision) => {
      let number;
      if (decision === 'allow' && SIGN_IN_LIKE.includes(invite.purpose)) {
        number = window.prompt('Type the two-digit number shown where the sign-in waits (ask the person signing in).');
        if (!number) return;
      }
      try {
        const r = await api(`/api/v1/group-invites/${enc(invite.id)}/answer`, { method: 'POST', body: { decision, ...(number ? { number } : {}) } });
        flash('success', decision === 'deny' ? (r.status === 'denied' ? 'Denied.' : 'Your vote against is recorded; the others may still approve.') : r.status === 'allowed' ? 'Approved: that was the last approval needed.' : 'Approval recorded; remaining approvals and mandatory waits still apply.');
      } catch (error) { flashError(error); }
      await load();
    };
    const invites = data.items.filter(i => !isIdentity(i));
    const rows = invites.map(i => [
      [h('strong', {}, who(i.asker)), h('div', { class: 'small muted' }, `for “${i.label}” · ${ruleOf(i)}`)],
      [h('span', { class: 'mono' }, i.action), h('div', { class: 'small muted' }, `on ${i.audience}${i.resource ? ` · resource ${i.resource}` : ''}${i.device_name ? ` · from ${i.device_name}` : ''}`)],
      relative(Math.floor(i.deadline / 1000)),
      i.answered ? h('div', {}, h('span', { class: 'muted small' }, i.answered.decision === 'allow' ? 'You approved' : 'You denied'),
        i.answered.decision === 'allow' && i.not_before > Date.now() ? describe(h('button', { type: 'button', class: 'secondary small', onclick: () => answer(i, 'deny') }, 'Deny during the wait'), help.wait) : null) : h('div', { class: 'actions' },
        describe(h('button', { type: 'button', class: 'small', onclick: () => answer(i, 'allow') }, 'Approve'), help.approve),
        describe(h('button', { type: 'button', class: 'secondary small', onclick: () => answer(i, 'deny') }, 'Deny'), help.deny),
        confirmButton('Mute', `Stop all invites from ${who(i.asker)}?`, async () => { await api(`/api/v1/group-invites/${enc(i.id)}/mute`, { method: 'POST' }); await load(); }, { confirmLabel: 'Yes, mute', describedBy: help.mute }))
    ]);
    replace(box,
      h('p', { class: 'muted small' }, data.enabled ? 'Other accounts\' group gates ask the members of a group you are in. Each says how many must approve and what a refusal does.' : 'Group invites are off: nobody\'s group gate asks you.', ' ', toggle),
      rows.length ? [h('ul', { class: 'button-help' }, help.approve, help.deny, help.mute, invites.some(i => i.answered) ? help.wait : null), table(['Asked by', 'Wants to', 'Until', ''], rows)] : h('p', { class: 'muted' }, 'No group invites are waiting.'),
      data.muted.length ? h('div', { class: 'small' }, h('strong', {}, 'Muted: '), data.muted.map(m => h('span', {}, who(m.asker), ' ', describe(h('button', { type: 'button', class: 'secondary small', onclick: async () => { await api(`/api/v1/group-invites/mutes/${enc(m.id)}`, { method: 'DELETE' }); await load(); } }, 'Unmute'), help.unmute), ' ')), h('ul', { class: 'button-help' }, help.unmute)) : null);
  };
  return { box, load, questions: questions.box };
}

/** The "Members of a group" gate form: the organisation and group come from your own memberships. */
export async function groupGateForm() {
  // Memberships come only from the vendors this server can ask; without one there is nothing to choose.
  const sources = state.config.group_gate_sources;
  if (!sources.length) return null;
  let memberships = [];
  try { memberships = (await api('/api/v1/memberships')).items.filter(m => m.live && PROVIDERS[m.provider]); } catch { /* the form explains */ }
  const options = memberships.map(m => h('option', { value: JSON.stringify({ provider: m.provider, org: m.org, ...(m.group ? { group: m.group } : {}) }) }, `${PROVIDERS[m.provider]} ${m.org}${m.group ? ` · group ${m.group}` : ' · anyone in it'}`));
  const prices = state.config?.prices || {};
  const form = h('form', { class: 'stack', id: 'gate-group-form' },
    h('h3', {}, 'Members of a group'),
    h('p', { class: 'muted small' }, `Members of a ${either(sources.map(s => GROUPS[s]))} approve from their own devicebasedauth.org accounts. You can name only groups your linked accounts are in.`),
    labeled('Label', h('input', { name: 'label', required: true, maxlength: 80, value: 'Release team' }), 'Your name for this gate, shown in the gate list and to the members it asks.'),
    options.length ? labeled('Group', h('select', { name: 'target', required: true }, options), 'Who may approve: the members of this team or group (or anyone in the organisation), from the memberships of your linked accounts.') : h('p', { class: 'small muted' }, `Link a ${either(sources.map(s => PROVIDERS[s]))} account that belongs to an organisation first.`),
    labeled('Approvals needed', h('input', { name: 'n', type: 'number', min: 1, max: 5, value: 1, required: true }), 'How many members must approve (1 to 5). Any one member\'s deny refuses the request.'),
    checkLabel(h('input', { name: 'include_owner', type: 'checkbox' }), ' Let me count as one of them', 'Ticked, your own approval counts toward the number needed (if you are in the group). Leave it off when someone other than you must approve.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit', disabled: !options.length }, 'Add group gate'), `Adds the gate. Each request that asks it costs your balance ${usd(prices.gate)}, plus ${usd(prices.group_invite)} for each member invited (up to 25). A group gate cannot guard your dashboard sign-in. The organisation's admin must have let devicebasedauth.org read its members.`)));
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

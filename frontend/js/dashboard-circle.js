/** B19: person-owned circles. All remote text is rendered with h(), never HTML. */
import { api } from './api.js';
import { h, replace, field, money, copyButton } from './html.js';
import { state, enc, flash, busy, render, confirmButton } from './dashboard.js';

const path = id => `/api/v1/circles/${enc(id)}`;
const at = value => value ? new Date(value).toLocaleString() : 'Not scheduled';
const input = (name, label, value, attrs = {}) => h('label', {}, label, h('input', { name, value, required: true, ...attrs }));
const number = (name, label, value, min, max) => input(name, label, value, { type: 'number', min, max, step: 1 });

/** Local-only until the joined-stack acceptance and recovery checks are complete. */
export async function circleView(_arg, current) {
  if (!state.config.circles) return h('p', {}, 'Circle setup is not available on this server yet.');
  const [gates, memberships, notices] = await Promise.all([api('/api/v1/circles'), api('/api/v1/circle-memberships'), api('/api/v1/circle-notices')]);
  if (!current()) return [];
  const gate = gates.items.find(g => g.kind === 'circle' && g.state !== 'deleted');
  const owned = gate ? await circlePanel(await api(path(gate.id))) : createForm();
  return [h('h1', {}, 'My circle'), h('p', {}, 'People you choose can help you slow down and check a request. You can stop sharing at any time.'),
    h('p', { class: 'muted' }, 'Development preview. This protects only actions that a service requires your circle to approve. It cannot pause a bank payment.'), owned,
    h('h2', {}, 'Circles I help'), memberships.items.length ? memberships.items.map(m => h('section', { class: 'card stack' },
      h('h3', {}, m.label), h('p', {}, `Account: ${m.owner}`),
      h('p', {}, m.owner_blocked ? 'The protected person has stopped sharing with you.' : m.sharing ? 'You receive requests and circle change notices.' : 'You have stopped receiving requests and notices.'),
      h('p', {}, 'Stopping messages does not remove your approval role. Ask the person to announce your removal if you want to leave.'),
      h('button', { type: 'button', class: 'secondary', onclick: async () => {
        try { await api(`/api/v1/circle-memberships/${enc(m.owner)}/${enc(m.gate)}/sharing`, { method: 'PUT', body: { enabled: !m.sharing } }); await render(); }
        catch (error) { flash('error', error.message); }
      } }, m.sharing ? 'Stop receiving' : 'Receive again'))) : h('p', {}, 'You have not accepted a circle invitation.'),
    h('h2', {}, 'Circle change notices'), notices.items.length ? await Promise.all(notices.items.map(noticePanel)) : h('p', {}, 'No change notices.'),
    h('p', {}, h('a', { href: '#approvals' }, 'Open approval requests')), h('button', { type: 'button', class: 'secondary', onclick: () => render() }, 'Refresh circle')];
}

function createForm() {
  const form = h('form', { class: 'stack', id: 'circle-create' }, h('h2', {}, 'Choose your circle'),
    input('label', 'Circle name', 'My chosen people', { maxlength: 80 }), number('n', 'People who must approve', 2, 1, 5),
    number('minutes', 'Minimum wait in minutes', 5, 0, 1440),
    h('p', {}, 'Each person joins from their own account. You cannot count as one of your own approvers. Invite people before turning protection on.'),
    h('button', { type: 'submit' }, 'Create circle'));
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    try { await api('/api/v1/gates', { method: 'POST', body: { kind: 'circle', label: field(form, 'label'), n: Number(field(form, 'n')), min_wait_s: Number(field(form, 'minutes')) * 60 } }); await render(); }
    catch (error) { flash('error', error.message); }
  }); });
  return form;
}

async function circlePanel(gate) {
  const review = h('div', { id: 'circle-review', 'aria-live': 'polite' });
  const propose = change => reviewChange(gate, change, review, services.bindings.find(s => s.id === change.detach_service));
  const services = await api(`${path(gate.id)}/services`);
  const attachments = h('section', { class: 'stack', id: 'circle-services' }, h('h3', {}, 'Services using this circle'),
    services.bindings.length ? services.bindings.map(s => h('section', { class: 'card stack' },
      h('p', {}, `${s.audience} account ${s.service_account}: ${s.state === 'active' ? 'circle required' : 'released'}.`),
      s.state === 'active' ? h('button', { type: 'button', class: 'secondary', onclick: () => propose({ detach_service: s.id }) }, 'Review releasing this service') : null)) : h('p', {}, 'No service has attached this circle yet.'));
  const rows = gate.members.map(m => h('section', { class: 'card stack', dataset: { member: m.account } },
    h('h3', {}, m.label), h('p', { class: 'small' }, `Account: ${m.account}`),
    h('p', {}, m.approval_announced ? 'Can approve or veto.' : 'Can watch and veto. Approval power is not on yet.'),
    h('p', {}, m.sharing && m.receiving ? 'Sharing is on.' : m.sharing ? 'This person stopped receiving.' : 'You stopped sharing with this person.'),
    h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'secondary', onclick: async () => {
        try { await api(`${path(gate.id)}/members/${enc(m.account)}/sharing`, { method: 'PUT', body: { enabled: !m.sharing } }); await render(); }
        catch (error) { flash('error', error.message); }
      } }, m.sharing ? 'Stop sharing now' : 'Share again'),
      gate.state === 'active' && !m.approval_announced ? h('button', { type: 'button', onclick: () => propose({ enable_members: [m.account] }) }, 'Give approval role after a day') : null,
      gate.state === 'active' && gate.members.length > 1 ? h('button', { type: 'button', class: 'secondary', onclick: () => propose({ remove_members: [m.account], n: Math.min(gate.n, gate.members.filter(p => p.account !== m.account && p.approval_announced).length) }) }, 'Remove after a day') : null)));
  let pending = null;
  const pendingId = gate.pending_change || gate.pending_notice;
  if (pendingId) {
    const change = await api(`${path(gate.id)}/changes/${enc(pendingId)}`);
    pending = h('section', { class: 'card stack', id: 'circle-pending' }, h('h3', {}, 'Announced change'), changeDetails(change),
      ['announcing', 'waiting'].includes(change.status) ? confirmButton('Cancel change', 'Keep the current protection?', async () => {
        await api(`${path(gate.id)}/changes/${enc(change.id)}`, { method: 'DELETE' }); await render();
      }, { confirmLabel: 'Keep current protection' }) : null);
  }
  const policy = h('form', { class: 'stack', id: 'circle-policy' }, h('h3', {}, 'Change protection'),
    number('n', 'People who must approve', gate.n, 1, 5), number('minutes', 'Minimum wait in minutes', gate.min_wait_s / 60, 0, 1440),
    h('p', {}, 'Adding protection takes effect now. Reducing it takes effect after an announced 24-hour wait.'), h('button', { type: 'submit' }, 'Review protection change'));
  policy.addEventListener('submit', event => { event.preventDefault(); propose({ n: Number(field(policy, 'n')), min_wait_s: Number(field(policy, 'minutes')) * 60 }); });
  return h('section', { class: 'stack', id: 'owned-circle' }, h('h2', {}, gate.label), h('p', {}, `${gate.n} ${gate.n === 1 ? 'person' : 'people'} must approve. Minimum wait: ${gate.min_wait_s / 60} minutes. Any helper can veto while a request waits.`),
    h('p', {}, gate.state === 'active' ? 'Protection is on for services that require this circle.' : 'Not on yet. Ask enough people to join, then turn it on.'),
    h('details', {}, h('summary', {}, 'Circle reference for a service'), h('code', {}, gate.id)),
    pending, attachments, rows.length ? rows : h('p', {}, 'No one has joined yet.'), invitationForm(gate),
    gate.invitations.length ? h('section', { class: 'stack' }, h('h3', {}, 'Waiting for people to join'), gate.invitations.map(i => h('div', { class: 'row' },
      h('span', {}, `${i.label} (${i.account}) · expires ${at(i.expires_at)}`), confirmButton('Cancel invitation', `Cancel the invitation to ${i.label}?`, async () => { await api(`${path(gate.id)}/invitations/${enc(i.id)}`, { method: 'DELETE' }); await render(); })))) : null,
    gate.state === 'pending' ? h('div', { class: 'actions' }, h('button', { type: 'button', onclick: async () => {
      try { await api(`/api/v1/gates/${enc(gate.id)}/activate`, { method: 'POST', body: {} }); await render(); }
      catch (error) { flash('error', error.message); }
    } }, 'Turn circle protection on'), confirmButton('Discard draft circle', 'Discard this circle before it is turned on?', async () => { await api(`/api/v1/gates/${enc(gate.id)}`, { method: 'DELETE' }); await render(); }))
      : [policy, h('button', { type: 'button', class: 'secondary', onclick: () => propose({ delete: true }) }, 'Review removing this circle')], review);
}

function invitationForm(gate) {
  let attempt = null;
  const output = h('div', { id: 'circle-invitation', 'aria-live': 'polite' });
  const form = h('form', { class: 'stack', id: 'circle-invite' }, h('h3', {}, 'Invite someone you know'),
    input('account', 'Their DBA account', '', { maxlength: 128 }), input('label', 'Their name', '', { maxlength: 80 }),
    h('p', {}, `An invitation costs ${money(state.config.prices.trust_change)}. You share the private link yourself. It sends no message until they accept.`),
    h('button', { type: 'submit' }, 'Make invitation link'), output);
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    const body = { account: field(form, 'account').trim(), label: field(form, 'label').trim() };
    const intent = JSON.stringify(body); if (attempt?.intent !== intent) attempt = { intent, key: crypto.randomUUID() };
    try {
      const r = await api(`${path(gate.id)}/invitations`, { method: 'POST', body, idempotencyKey: attempt.key });
      replace(output, h('p', {}, 'Share this link with the person you chose. It works only on their account.'),
        h('textarea', { readonly: true, 'aria-label': 'Private invitation link', rows: 4 }, r.join_url), copyButton('Copy invitation link', () => r.join_url), h('p', {}, `Expires ${at(r.expires_at)}.`));
    } catch (error) { flash('error', error.message); }
  }); });
  return form;
}

async function reviewChange(gate, change, box, service) {
  try {
    const quote = await api(`${path(gate.id)}/change-quote`);
    if (quote.version !== gate.policy_version) throw new Error('The circle changed. Refresh before reviewing this change.');
    const body = { ...change, version: quote.version, max_cost_microdollars: quote.price_microdollars };
    const operation = crypto.randomUUID();
    const yes = h('button', { type: 'button' }, 'Announce this change');
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      try { await api(`${path(gate.id)}/changes`, { method: 'POST', body, idempotencyKey: operation }); await render(); }
      catch (error) { flash('error', error.message); yes.disabled = false; }
    });
    replace(box, h('section', { class: 'card stack' }, h('h3', {}, 'Review circle change'),
      h('p', {}, change.delete ? 'Remove this circle and release its attached services after the announced day. Other services still requiring its old reference will deny.' : change.detach_service ? 'Release the chosen service from this circle after the announced day. Your circle stays in place.' : `Required approvals: ${change.n ?? gate.n}. Minimum wait: ${(change.min_wait_s ?? gate.min_wait_s) / 60} minutes.`),
      service ? h('p', {}, `Service: ${service.audience}. Account: ${service.service_account}.`) : null,
      change.remove_members?.length ? h('p', {}, 'Remove: ', change.remove_members.map(a => gate.members.find(m => m.account === a)?.label || a).join(', ')) : null,
      change.enable_members?.length ? h('p', {}, 'Give approval power to: ', change.enable_members.map(a => gate.members.find(m => m.account === a)?.label || a).join(', ')) : null,
      h('p', {}, 'Weakening waits 24 hours after change notices are stored. Adding protection applies now. No helper can block their own removal.'),
      h('p', {}, `${quote.recipients} consenting people will receive an inbox notice. Total: ${money(quote.price_microdollars)}. Push delivery does not prove that anyone read it.`),
      yes, h('button', { type: 'button', class: 'secondary', onclick: () => replace(box) }, 'Keep current protection')));
    box.scrollIntoView({ block: 'nearest' });
  } catch (error) { flash('error', error.message); }
}

function changeDetails(change) {
  return h('div', { class: 'stack' }, h('p', {}, `Status: ${change.status}. Takes effect: ${at(change.effective_at)}.`),
    change.change?.detach_service ? h('p', {}, `Release ${change.change.detach_service.audience} account ${change.change.detach_service.service_account} from this circle.`) : null,
    h('p', {}, `${change.delivery.reached} inbox ${change.delivery.reached === 1 ? 'notice' : 'notices'} stored. ${change.delivery.waiting} still waiting. ${change.delivery.stopped} stopped sharing.`),
    change.delivery.failed ? h('p', {}, 'Some notices could not be stored. Protection stays in place. Cancel this proposal and review a new one to try again.') : null,
    change.status === 'announcing' ? h('p', {}, 'The 24-hour clock has not started. Refresh to check the notices.') : null);
}

async function noticePanel(row) {
  let change;
  try { change = await api(`/api/v1/circle-notices/${enc(row.owner)}/${enc(row.gate)}/${enc(row.change)}`); } catch { /* Retained summary remains useful if source history aged out. */ }
  const s = row.summary;
  return h('section', { class: 'card stack' }, h('h3', {}, row.label), h('p', {}, `From account ${row.owner}, announced ${at(row.created_at)}.`),
    h('p', {}, s.deleted ? 'The person plans to remove this circle.' : s.detach_service ? `The person plans to release ${s.detach_service.audience} account ${s.detach_service.service_account} from this circle.` : `Required approvals: ${s.n}. Minimum wait: ${s.min_wait_s / 60} minutes. Approvers removed: ${s.removed_members}. New approvers: ${s.added_approvers}.`),
    change ? changeDetails(change) : h('p', {}, 'The current outcome is unavailable. This saved notice is not proof that the change took effect.'));
}

/** A private invitation is inspected first; joining always needs a deliberate click. */
export async function circleJoinView(token, current) {
  if (!state.config.circles) return h('p', {}, 'Circle invitations are not available on this server yet.');
  const info = await api('/api/v1/circle-invitations/inspect', { method: 'POST', body: { token } });
  if (!current()) return [];
  const join = h('button', { type: 'button', onclick: async () => {
    join.disabled = true;
    try { await api('/api/v1/circle-invitations/accept', { method: 'POST', body: { token } }); location.replace('#circle'); }
    catch (error) { flash('error', error.message); join.disabled = false; }
  } }, 'Join this circle');
  return [h('h1', {}, 'Join a circle'), h('h2', {}, info.circle.label), h('p', {}, `Protected account: ${info.account}. They know you as ${info.member_label}.`),
    h('p', {}, `${info.circle.n} ${info.circle.n === 1 ? 'person' : 'people'} must approve. Minimum wait: ${info.circle.min_wait_s / 60} minutes.`),
    h('p', {}, 'You may receive who asks, what they want to do, the affected service and device, and protection change notices. You can stop receiving at any time.'),
    h('p', {}, 'You can approve or veto requests. If the circle is already on, a new approval role needs a separate announced 24-hour wait. The person can remove you after the same wait.'),
    h('p', {}, 'Check with the person through a way you already trust before joining.'), join, h('a', { href: '#circle' }, 'Do not join')];
}

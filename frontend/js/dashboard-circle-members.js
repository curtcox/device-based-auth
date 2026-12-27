/** The people and agents of a circle (dashboard-circle.js): its members, inviting one, and the circles you help in. */
import { api } from './api.js';
import { h, replace, field, money, copyButton } from './html.js';
import { state, enc, busy, render, confirmButton, flashError } from './dashboard.js';
import { labeled, withHelp, describe } from './help.js';
import { isIdentity } from './dashboard-identity.js';

export const path = id => `/api/v1/circles/${enc(id)}`;
export const at = value => value ? new Date(value).toLocaleString() : 'Not scheduled';
export const input = (name, label, value, help, attrs = {}) => labeled(label, h('input', { name, value, required: true, ...attrs }), help);

/** What the two sides together make a member, in words. `mine` and `theirs`: what this side and the other said (theirs is unknown to a helper). */
function kindText(mine, theirs, helper) {
  if (mine === 'agent' || theirs === 'agent') return `Counts as a software agent. To count as a person, ${helper ? 'ask to be' : 'it must be'} removed and invited again as one.`;
  if (mine === 'person') return helper ? 'You said that a person answers here.' : theirs === 'person' ? 'Counts as a person.' : 'You said this is a person. It counts as one once they say so too, on their My circle page.';
  return helper ? 'You have not said whether a person or a software agent answers here, so you do not count as a person.' : `Does not count as a person: ${theirs === 'person' ? 'they say they are one, and you have not' : 'neither of you has said it is one'}.`;
}

/** What a member is said to be, with the buttons to say it, sent to `url`. `who`: the words for whose account it is. */
function kindPart({ mine, theirs, helper = false, who, url }) {
  const text = h('p', {}, kindText(mine, theirs, helper));
  if (mine === 'agent' || theirs === 'agent') return text;
  const say = async as => { await api(url, { method: 'PUT', body: { as } }); await render(); };
  return h('div', { class: 'stack' }, text, h('div', { class: 'actions' },
    mine === 'person' ? null : withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => say('person').catch(flashError) }, 'Say it is a person'), `Records that a person answers from ${who}. It counts once both sides have said so. You may be asked to confirm your sign-in.`),
    confirmButton('Say it is an agent', `Say that a program answers from ${who}?`, () => say('agent'), { confirmLabel: 'Yes, an agent', help: `Records at once that a program, not a person, answers from ${who}. Its approvals still count, but not as a person's. It can count as a person again only by a new invitation.` })));
}

/** One member of a circle of yours. */
export const memberCard = (gate, m, propose) => h('section', { class: 'card stack', dataset: { member: m.account } },
  h('h3', {}, m.label), h('p', { class: 'small' }, `Account: ${m.account}`),
  h('p', {}, isIdentity(gate) ? (m.approval_announced ? 'Can confirm that it is you, or say that it is not.' : 'Can say that it is not you. Their “it is them” does not count yet.') : m.approval_announced ? 'Can approve or refuse.' : gate.on_deny === 'vote' ? 'Has no vote yet, and is not asked.' : 'Can watch and veto. Approval power is not on yet.'),
  h('p', {}, m.sharing && m.receiving ? 'Sharing is on.' : m.sharing ? 'This person stopped receiving.' : 'You stopped sharing with this person.'),
  kindPart({ mine: m.stated.owner, theirs: m.stated.member, who: `${m.label}’s account`, url: `${path(gate.id)}/members/${enc(m.account)}/kind` }),
  memberActions(gate, m, propose));

/** One circle you help in. */
export const membershipCard = m => h('section', { class: 'card stack' },
  h('h3', {}, m.label), h('p', {}, `Account: ${m.owner}`), isIdentity(m) ? h('p', {}, 'You confirm that it is really them who asks, not what they ask for.') : null,
  h('p', {}, m.owner_blocked ? 'The protected person has stopped sharing with you.' : m.sharing ? 'You receive requests and circle change notices.' : 'You have stopped receiving requests and notices.'),
  kindPart({ mine: m.as, helper: true, who: 'your account', url: `/api/v1/circle-memberships/${enc(m.owner)}/${enc(m.gate)}/kind` }),
  h('p', {}, 'Stopping messages does not remove your approval role. Ask the person to announce your removal if you want to leave.'),
  withHelp(h('button', { type: 'button', class: 'secondary', onclick: async () => {
    try { await api(`/api/v1/circle-memberships/${enc(m.owner)}/${enc(m.gate)}/sharing`, { method: 'PUT', body: { enabled: !m.sharing } }); await render(); }
    catch (error) { flashError(error); }
  } }, m.sharing ? 'Stop receiving' : 'Receive again'), m.sharing
    ? `Stops sending you ${m.owner}’s requests and circle notices at once. You keep your approval role, and their requests that need you may be refused while you are not receiving them.`
    : `Starts sending you ${m.owner}’s requests and notices again, if they still share with you. You may be asked to confirm your sign-in.`));

/** Removing a member, with the numbers lowered to what the others can still meet. */
function withoutMember(gate, m) {
  const left = gate.members.filter(p => p.account !== m.account && p.approval_announced);
  const owner = gate.owner_votes ? 1 : 0;
  const n = Math.min(gate.n, left.length + owner);
  return { remove_members: [m.account], n, min_people: Math.min(gate.min_people, n, left.filter(p => p.as === 'person').length + owner) };
}

/** A member's buttons, each with what it does and when it takes effect. */
function memberActions(gate, m, propose) {
  return h('div', { class: 'actions' },
    withHelp(h('button', { type: 'button', class: 'secondary', onclick: async () => {
      try { await api(`${path(gate.id)}/members/${enc(m.account)}/sharing`, { method: 'PUT', body: { enabled: !m.sharing } }); await render(); }
      catch (error) { flashError(error); }
    } }, m.sharing ? 'Stop sharing now' : 'Share again'), m.sharing
      ? `Stops sending ${m.label} your requests and circle notices at once, and withdraws ones waiting for them. They keep their approval role and still count, so requests may be refused if too few helpers still receive them.`
      : `Starts sending ${m.label} your requests and circle notices again. You may be asked to confirm your sign-in.`),
    gate.state === 'active' && !m.approval_announced ? withHelp(h('button', { type: 'button', onclick: () => propose({ enable_members: [m.account] }) }, 'Give approval role after a day'),
      `Shows what letting ${m.label} approve requests would cost. Nothing changes until you announce it; they can approve 24 hours later.`) : null,
    gate.state === 'active' && gate.members.length > 1 ? withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => propose(withoutMember(gate, m)) }, 'Remove after a day'),
      `Shows what removing ${m.label} would mean and cost. Nothing changes until you announce it; they are removed 24 hours later. If too few approvers would remain, the numbers who must approve drop to match.`) : null);
}

export function invitationForm(gate) {
  let attempt = null;
  const output = h('div', { id: 'circle-invitation', 'aria-live': 'polite' });
  const form = h('form', { class: 'stack', id: 'circle-invite' }, h('h3', {}, 'Invite someone you know'),
    input('account', 'Their DBA account', '', 'The devicebasedauth.org account id of the person you want to invite; ask them for it. The link works only for that account.', { maxlength: 128 }),
    input('label', 'Their name', '', 'What you call them, up to 80 characters. You see it in your circle, and their invitation shows it to them.', { maxlength: 80 }),
    labeled('Who answers from that account', h('select', { name: 'as' }, h('option', { value: 'person' }, 'A person'), h('option', { value: 'agent' }, 'A software agent')), 'They must accept exactly this. An agent has a vote like anyone, but never counts as one of the people your circle needs. Agents that share a model, a host or an owner are not independent, and devicebasedauth.org cannot tell.'),
    h('p', {}, `An invitation costs ${money(state.config.prices.trust_change)}. You share the private link yourself. It sends no message until they accept.`),
    withHelp(h('button', { type: 'submit' }, 'Make invitation link'), `Charges ${money(state.config.prices.trust_change)} and makes a private link that expires in two days. Once they join, ${isIdentity(gate) ? 'they are asked whether it is really you, and can stop a request by saying it is not; their “it is them” counts' : gate.on_deny === 'vote' ? 'they receive circle notices, and your requests with a vote on them' : 'they receive your requests and circle notices and can veto them, and can approve them'} ${gate.state === 'active' ? 'after an announced 24-hour wait' : 'once protection is on'}.`), output);
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    const body = { account: field(form, 'account').trim(), label: field(form, 'label').trim(), as: field(form, 'as') };
    const intent = JSON.stringify(body); if (attempt?.intent !== intent) attempt = { intent, key: crypto.randomUUID() };
    try {
      const r = await api(`${path(gate.id)}/invitations`, { method: 'POST', body, idempotencyKey: attempt.key });
      const told = h('p', { id: `invite-${crypto.randomUUID()}` }, 'Share this link with the person you chose. It works only on their account.');
      replace(output, told,
        describe(h('textarea', { readonly: true, 'aria-label': 'Private invitation link', rows: 4 }, r.join_url), told),
        withHelp(copyButton('Copy invitation link', () => r.join_url), 'Copies the link, to send to them through a way you already trust.'), h('p', {}, `Expires ${at(r.expires_at)}.`));
    } catch (error) { flashError(error); }
  }); });
  return form;
}


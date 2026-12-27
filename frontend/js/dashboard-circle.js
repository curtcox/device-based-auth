/** B19: person-owned circles. All remote text is rendered with h(), never HTML. */
import { api } from './api.js';
import { h, replace, field, money, copyButton } from './html.js';
import { state, enc, busy, render, confirmButton, flashError } from './dashboard.js';
import { pageIntro, labeled, withHelp, describe } from './help.js';

const path = id => `/api/v1/circles/${enc(id)}`;
const at = value => value ? new Date(value).toLocaleString() : 'Not scheduled';
const input = (name, label, value, help, attrs = {}) => labeled(label, h('input', { name, value, required: true, ...attrs }), help);
const number = (name, label, value, min, max, help) => input(name, label, value, help, { type: 'number', min, max, step: 1 });
const HELP = {
  n: 'How many of your helpers must approve a request before it goes ahead, 1 to 5. You never count as one of them.',
  on_deny: 'What it takes to stop a request. With counted votes, one person who says no does not stop it alone: it is refused once too few are left who could still approve. Each vote against is final.',
  minutes: 'Every request waits at least this long before an approval lets it through, so your helpers have time to refuse. 0 to 1440 (one day).'
};

/** What the My circle page is for. */
const circleIntro = () => pageIntro({
  what: 'Choose people you trust, on their own devicebasedauth.org accounts, who must approve before certain actions on your account go ahead, and see the circles you help in.',
  why: 'Set one up if you want a second pair of eyes on risky actions, for example in case someone pressures you or takes over your devices. Services that support it then wait for your circle.',
  more: [
    'Your helpers see each request (who asks, what they want to do, and the service and device involved) and can approve or refuse it. You choose whether one refusal stops it or the votes are counted. A request nobody approves in time is refused. Making protection stronger takes effect at once; making it weaker (fewer approvers, a shorter wait, counting votes instead of letting one refusal stop a request, removing someone or the whole circle) is announced to your helpers and takes effect 24 hours later, so nobody can quietly switch it off.',
    'You can have up to 8 circles, each with its own people and its own rule: say, one for spending and another for who may recover your account. One circle never stands in for another.',
    'A circle protects only actions that a service requires your circle to approve. It cannot pause a bank payment. Each invitation and each announced change is charged to your balance.',
    h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/gate.html' }, 'Gate'), ' and ', h('a', { href: '/docs/concepts/approval.html' }, 'Approval'), '; prices are on the ', h('a', { href: '/pricing.html' }, 'pricing'), ' page.')
  ]
});

const minutes = seconds => `${seconds / 60} ${seconds === 60 ? 'minute' : 'minutes'}`;
const rule = gate => `${gate.n} ${gate.n === 1 ? 'person' : 'people'} must approve. ${gate.on_deny === 'vote' ? 'Votes are counted: a refusal is one vote against.' : 'One refusal stops a request.'} Minimum wait: ${minutes(gate.min_wait_s)}.`;
const refusals = value => labeled('A refusal', h('select', { name: 'on_deny' }, [['veto', 'Stops the request at once'], ['vote', 'Is one vote against']].map(([v, text]) => h('option', { value: v, selected: v === value }, text))), HELP.on_deny);
/** The settings the two forms share, as the API takes them. */
const settingsIn = form => ({ n: Number(field(form, 'n')), min_wait_s: Number(field(form, 'minutes')) * 60, on_deny: field(form, 'on_deny') });
const refresh = () => withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => render() }, 'Refresh circle'), 'Reloads this page to show who has joined, new notices and how announced changes are going.');

/** Show the page at `hash`: again, when it is the one shown. */
const go = hash => { if (location.hash === hash) return render(); location.hash = hash; };

/** The account's circles, when it has several: each opens on a page of its own. */
const circleList = circles => h('section', { class: 'stack', id: 'owned-circles' }, circles.map(gate => h('section', { class: 'card stack' },
  h('h2', {}, h('a', { href: `#circle/${enc(gate.id)}` }, gate.label)), h('p', {}, rule(gate)),
  h('p', {}, `${gate.state === 'active' ? 'Protection is on.' : 'Not on yet.'} ${gate.members.length} ${gate.members.length === 1 ? 'person has' : 'people have'} joined.${gate.pending_change ? ' A change is announced.' : ''}`))));

/** One of several circles, on its own page. */
async function oneCircle(id, current) {
  const gate = await api(path(id));
  const shown = gate.state === 'deleted' ? h('p', { id: 'circle-removed' }, `“${gate.label}” was removed. Nothing requires it any more, except credentials that name it, which are refused.`) : await circlePanel(gate);
  return current() ? [h('h1', {}, 'My circle'), h('p', {}, h('a', { href: '#circle' }, 'All my circles')), shown, refresh()] : [];
}

/** `#circle`: the account's circles, and those it helps in; `#circle/<gate id>`: one of its own. */
export async function circleView(id, current) {
  if (!state.config.circles) return [h('h1', {}, 'My circle'), circleIntro(), h('p', {}, 'Circle setup is not available on this server yet.')];
  if (id) return oneCircle(id, current);
  const [gates, memberships, notices] = await Promise.all([api('/api/v1/circles'), api('/api/v1/circle-memberships'), api('/api/v1/circle-notices')]);
  if (!current()) return [];
  const circles = gates.items;
  const owned = circles.length > 1 ? circleList(circles) : circles.length ? await circlePanel(await api(path(circles[0].id))) : null;
  return [h('h1', {}, 'My circle'), circleIntro(), h('p', {}, 'People you choose can help you slow down and check a request. You can stop sharing at any time.'),
    h('p', { class: 'muted' }, 'Development preview. This protects only actions that a service requires your circle to approve. It cannot pause a bank payment.'), owned,
    circles.length ? h('details', {}, h('summary', {}, 'Add another circle'), createForm()) : createForm(),
    h('h2', {}, 'Circles I help'), memberships.items.length ? memberships.items.map(m => h('section', { class: 'card stack' },
      h('h3', {}, m.label), h('p', {}, `Account: ${m.owner}`),
      h('p', {}, m.owner_blocked ? 'The protected person has stopped sharing with you.' : m.sharing ? 'You receive requests and circle change notices.' : 'You have stopped receiving requests and notices.'),
      h('p', {}, 'Stopping messages does not remove your approval role. Ask the person to announce your removal if you want to leave.'),
      withHelp(h('button', { type: 'button', class: 'secondary', onclick: async () => {
        try { await api(`/api/v1/circle-memberships/${enc(m.owner)}/${enc(m.gate)}/sharing`, { method: 'PUT', body: { enabled: !m.sharing } }); await render(); }
        catch (error) { flashError(error); }
      } }, m.sharing ? 'Stop receiving' : 'Receive again'), m.sharing
        ? `Stops sending you ${m.owner}’s requests and circle notices at once. You keep your approval role, and their requests that need you may be refused while you are not receiving them.`
        : `Starts sending you ${m.owner}’s requests and notices again, if they still share with you. You may be asked to confirm your sign-in.`))) : h('p', {}, 'You have not accepted a circle invitation.'),
    h('h2', {}, 'Circle change notices'), notices.items.length ? await Promise.all(notices.items.map(noticePanel)) : h('p', {}, 'No change notices.'),
    h('p', {}, h('a', { href: '#approvals' }, 'Open approval requests')), refresh()];
}

function createForm() {
  const form = h('form', { class: 'stack', id: 'circle-create' }, h('h2', {}, 'Choose your circle'),
    input('label', 'Circle name', 'My chosen people', 'A name for your circle, up to 80 characters. The people you invite see it.', { maxlength: 80 }), number('n', 'People who must approve', 2, 1, 5, HELP.n),
    refusals('veto'), number('minutes', 'Minimum wait in minutes', 5, 0, 1440, HELP.minutes),
    h('p', {}, 'Each person joins from their own account. You cannot count as one of your own approvers. Invite people before turning protection on.'),
    withHelp(h('button', { type: 'submit' }, 'Create circle'), 'Creates a draft circle. Nothing is protected yet: invite people next, then turn protection on once enough have joined.'));
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    try { const made = await api('/api/v1/gates', { method: 'POST', body: { kind: 'circle', label: field(form, 'label'), ...settingsIn(form) } }); await go(`#circle/${enc(made.id)}`); }
    catch (error) { flashError(error); }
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
      s.state === 'active' ? withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => propose({ detach_service: s.id }) }, 'Review releasing this service'),
        'Shows what releasing this service would mean and cost. Nothing changes until you announce it; the service then stops requiring your circle 24 hours later.') : null)) : h('p', {}, 'No service has attached this circle yet.'));
  const rows = gate.members.map(m => h('section', { class: 'card stack', dataset: { member: m.account } },
    h('h3', {}, m.label), h('p', { class: 'small' }, `Account: ${m.account}`),
    h('p', {}, m.approval_announced ? 'Can approve or refuse.' : gate.on_deny === 'vote' ? 'Has no vote yet, and is not asked.' : 'Can watch and veto. Approval power is not on yet.'),
    h('p', {}, m.sharing && m.receiving ? 'Sharing is on.' : m.sharing ? 'This person stopped receiving.' : 'You stopped sharing with this person.'),
    memberActions(gate, m, propose)));
  let pending = null;
  const pendingId = gate.pending_change || gate.pending_notice;
  if (pendingId) {
    const change = await api(`${path(gate.id)}/changes/${enc(pendingId)}`);
    pending = h('section', { class: 'card stack', id: 'circle-pending' }, h('h3', {}, 'Announced change'), changeDetails(change),
      ['announcing', 'waiting'].includes(change.status) ? confirmButton('Cancel change', 'Keep the current protection?', async () => {
        await api(`${path(gate.id)}/changes/${enc(change.id)}`, { method: 'DELETE' }); await render();
      }, { confirmLabel: 'Keep current protection', help: 'Calls off this announced change at once and keeps your current protection. What you paid to announce it is not refunded.' }) : null);
  }
  const policy = h('form', { class: 'stack', id: 'circle-policy' }, h('h3', {}, 'Change protection'),
    number('n', 'People who must approve', gate.n, 1, 5, HELP.n), refusals(gate.on_deny), number('minutes', 'Minimum wait in minutes', gate.min_wait_s / 60, 0, 1440, HELP.minutes),
    h('p', {}, 'Adding protection takes effect now. Reducing it takes effect after an announced 24-hour wait.'),
    withHelp(h('button', { type: 'submit' }, 'Review protection change'), 'Shows the change and its price. Nothing changes until you announce it.'));
  policy.addEventListener('submit', event => { event.preventDefault(); propose(settingsIn(policy)); });
  return h('section', { class: 'stack', id: 'owned-circle' }, h('h2', {}, gate.label), h('p', {}, rule(gate)),
    h('p', {}, gate.state === 'active' ? 'Protection is on for services that require this circle.' : 'Not on yet. Ask enough people to join, then turn it on.'),
    h('details', {}, h('summary', {}, 'Circle reference for a service'), h('code', {}, gate.id)),
    pending, attachments, rows.length ? rows : h('p', {}, 'No one has joined yet.'), invitationForm(gate),
    gate.invitations.length ? h('section', { class: 'stack' }, h('h3', {}, 'Waiting for people to join'), gate.invitations.map(i => h('div', { class: 'row' },
      h('span', {}, `${i.label} (${i.account}) · expires ${at(i.expires_at)}`), confirmButton('Cancel invitation', `Cancel the invitation to ${i.label}?`, async () => { await api(`${path(gate.id)}/invitations/${enc(i.id)}`, { method: 'DELETE' }); await render(); },
        { help: 'Makes the link stop working at once, if they have not joined yet. Its fee is not refunded.' })))) : null,
    gate.state === 'pending' ? h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', onclick: async () => {
      try { await api(`/api/v1/gates/${enc(gate.id)}/activate`, { method: 'POST', body: {} }); await render(); }
      catch (error) { flashError(error); }
    } }, 'Turn circle protection on'), `Starts protection for services that require this circle. Needs at least ${gate.n} joined ${gate.n === 1 ? 'person' : 'people'}. Afterwards, weakening it or adding approvers takes an announced 24-hour wait.`),
    confirmButton('Discard draft circle', 'Discard this circle before it is turned on?', async () => { await api(`/api/v1/gates/${enc(gate.id)}`, { method: 'DELETE' }); await go('#circle'); },
      { help: 'Deletes this draft circle, its invitations and its list of members. Invitation fees are not refunded.' }))
      : [policy, withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => propose({ delete: true }) }, 'Review removing this circle'),
        'Shows what removing the whole circle would mean and cost. Nothing changes until you announce it; the circle is removed 24 hours later.')], review);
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
    gate.state === 'active' && gate.members.length > 1 ? withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => propose({ remove_members: [m.account], n: Math.min(gate.n, gate.members.filter(p => p.account !== m.account && p.approval_announced).length) }) }, 'Remove after a day'),
      `Shows what removing ${m.label} would mean and cost. Nothing changes until you announce it; they are removed 24 hours later. If too few approvers would remain, the number who must approve drops to match.`) : null);
}

function invitationForm(gate) {
  let attempt = null;
  const output = h('div', { id: 'circle-invitation', 'aria-live': 'polite' });
  const form = h('form', { class: 'stack', id: 'circle-invite' }, h('h3', {}, 'Invite someone you know'),
    input('account', 'Their DBA account', '', 'The devicebasedauth.org account id of the person you want to invite; ask them for it. The link works only for that account.', { maxlength: 128 }),
    input('label', 'Their name', '', 'What you call them, up to 80 characters. You see it in your circle, and their invitation shows it to them.', { maxlength: 80 }),
    h('p', {}, `An invitation costs ${money(state.config.prices.trust_change)}. You share the private link yourself. It sends no message until they accept.`),
    withHelp(h('button', { type: 'submit' }, 'Make invitation link'), `Charges ${money(state.config.prices.trust_change)} and makes a private link that expires in two days. Once they join, ${gate.on_deny === 'vote' ? 'they receive circle notices, and your requests with a vote on them' : 'they receive your requests and circle notices and can veto them, and can approve them'} ${gate.state === 'active' ? 'after an announced 24-hour wait' : 'once protection is on'}.`), output);
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    const body = { account: field(form, 'account').trim(), label: field(form, 'label').trim() };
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

async function reviewChange(gate, change, box, service) {
  try {
    const quote = await api(`${path(gate.id)}/change-quote`);
    if (quote.version !== gate.policy_version) throw new Error('The circle changed. Refresh before reviewing this change.');
    const body = { ...change, version: quote.version, max_cost_microdollars: quote.price_microdollars };
    const operation = crypto.randomUUID();
    const yes = h('button', { type: 'button' }, 'Announce this change');
    const yesHelp = `Charges ${money(quote.price_microdollars)} now and stores a notice in each consenting helper’s inbox. A weaker protection takes effect 24 hours after the notices are stored; a stronger one at once. You can cancel it until then.`;
    yes.addEventListener('click', async () => {
      yes.disabled = true;
      try { await api(`${path(gate.id)}/changes`, { method: 'POST', body, idempotencyKey: operation }); await render(); }
      catch (error) { flashError(error); yes.disabled = false; }
    });
    replace(box, h('section', { class: 'card stack' }, h('h3', {}, 'Review circle change'),
      h('p', {}, change.delete ? 'Remove this circle and release its attached services after the announced day. Other services still requiring its old reference will deny.' : change.detach_service ? 'Release the chosen service from this circle after the announced day. Your circle stays in place.' : rule({ ...gate, ...change })),
      service ? h('p', {}, `Service: ${service.audience}. Account: ${service.service_account}.`) : null,
      change.remove_members?.length ? h('p', {}, 'Remove: ', change.remove_members.map(a => gate.members.find(m => m.account === a)?.label || a).join(', ')) : null,
      change.enable_members?.length ? h('p', {}, 'Give approval power to: ', change.enable_members.map(a => gate.members.find(m => m.account === a)?.label || a).join(', ')) : null,
      h('p', {}, 'Weakening waits 24 hours after change notices are stored. Adding protection applies now. No helper can block their own removal.'),
      h('p', {}, `${quote.recipients} consenting people will receive an inbox notice. Total: ${money(quote.price_microdollars)}. Push delivery does not prove that anyone read it.`),
      withHelp(yes, yesHelp), withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => replace(box) }, 'Keep current protection'), 'Closes this review. Nothing changes and nothing is charged.')));
    box.scrollIntoView({ block: 'nearest' });
  } catch (error) { flashError(error); }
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
    h('p', {}, s.deleted ? 'The person plans to remove this circle.' : s.detach_service ? `The person plans to release ${s.detach_service.audience} account ${s.detach_service.service_account} from this circle.` : `${rule(s)} Approvers removed: ${s.removed_members}. New approvers: ${s.added_approvers}.`),
    change ? changeDetails(change) : h('p', {}, 'The current outcome is unavailable. This saved notice is not proof that the change took effect.'));
}

/** A private invitation is inspected first; joining always needs a deliberate click. */
export async function circleJoinView(token, current) {
  if (!state.config.circles) return [h('h1', {}, 'Join a circle'), pageIntro({ what: 'This page lets you accept an invitation to someone’s circle, the people who approve or refuse requests for their account.', why: 'Circles are turned off on this server, so the invitation cannot be used here.' }), h('p', {}, 'Circle invitations are not available on this server yet.')];
  const info = await api('/api/v1/circle-invitations/inspect', { method: 'POST', body: { token } });
  if (!current()) return [];
  const join = h('button', { type: 'button', onclick: async () => {
    join.disabled = true;
    try { await api('/api/v1/circle-invitations/accept', { method: 'POST', body: { token } }); location.replace('#circle'); }
    catch (error) { flashError(error); join.disabled = false; }
  } }, 'Join this circle');
  return [h('h1', {}, 'Join a circle'), pageIntro({
    what: 'Decide whether to become one of the people who can approve or refuse requests for someone else’s account.',
    why: 'You are here because someone made you a private invitation link. Join only if you know them and they asked you.',
    more: ['Joining gives you a role, not access: you cannot act on their account. You can stop receiving their requests at any time on My circle; leaving the circle altogether is something they do, with an announced 24-hour wait. Joining costs you nothing.']
  }), h('h2', {}, info.circle.label), h('p', {}, `Protected account: ${info.account}. They know you as ${info.member_label}.`),
    h('p', {}, rule(info.circle)),
    h('p', {}, 'You may receive who asks, what they want to do, the affected service and device, and protection change notices. You can stop receiving at any time.'),
    h('p', {}, info.circle.on_deny === 'vote' ? 'Your answer is one vote for or against, and a vote against is final.' : 'You can approve a request, or stop it by refusing.', ' If the circle is already on, a new approval role needs a separate announced 24-hour wait. The person can remove you after the same wait.'),
    h('p', {}, 'Check with the person through a way you already trust before joining.'),
    withHelp(join, `Joins ${info.account}’s circle at once. You start receiving their change notices and requests, and answer them as described above.`), h('a', { href: '#circle' }, 'Do not join')];
}

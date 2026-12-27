/**
 * Dashboard parts for identity gates (^mp-identity-gate, spec/identity-checks.md): what they are
 * called on the My circle page, and the question itself on the Approvals page, where the person who
 * was asked says how they checked and this browser's device signs it. Every text of a question comes
 * from another account or a site: h() sets it as text, never as HTML.
 */
import { identityReceiptPayload } from '/lib/verify/index.js';
import { api } from './api.js';
import { h, replace, relative, field } from './html.js';
import { enc, flash, flashError, busy } from './dashboard.js';
import { currentDevice } from './auth.js';
import { labeled, withHelp } from './help.js';

export const isIdentity = gate => gate?.kind === 'identity';

/** What an identity gate needs, in words (as rule() of dashboard-circle.js says it for a circle). */
export const identityRule = gate => `${gate.n} ${gate.n === 1 ? 'person must' : 'people must'} confirm that it is really you${gate.min_people < gate.n ? `, at least ${gate.min_people} of them people and not software agents` : ''}. One “not them” stops the request. A check counts for ten minutes.`;

/** What an invitation to confirm someone asks of who accepts it. */
export const identityPromise = account => [
  h('p', { id: 'join-identity' }, h('strong', {}, 'You are asked to confirm who someone is, not to approve what they do.'), ` When ${account} asks for something important, you make sure that it is really them.`),
  h('ul', {},
    h('li', {}, 'Meet them, or call them yourself on a number you already have. Never trust a call or message you received: a voice can be copied, and a thief may hold their phone.'),
    h('li', {}, 'Ask them for the four words shown with the request.'),
    h('li', {}, 'Then say “it is them”, signed by this browser’s device, or “not them”, which stops the request and warns them.'))
];

const PURPOSES = { sign_in: 'sign in', dashboard: 'sign in to their dashboard', settings: 'change how their account is protected', recover: 'recover their account', reverify: 'change their account settings', confirm: 'keep using a device' };
const wants = q => PURPOSES[q.purpose] ?? h('span', { class: 'mono' }, q.action);

/** The question about one request, with its three answers. `done` runs after one was taken. */
function questionCard(invite, done) {
  const q = invite.identity_check.question; const device = currentDevice();
  const send = async (body, said) => {
    try { await api(`/api/v1/group-invites/${enc(invite.id)}/answer`, { method: 'POST', body }); flash('success', said); }
    catch (error) { flashError(error); }
    await done();
  };
  const refuse = (reason, text, help) => withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => send({ decision: 'deny', reason }, 'The request was stopped, and its owner was told.') }, text), help);
  const ways = [['', 'Choose how you checked'], ['in_person', 'I met them'], ['call_back', 'I called them on a number I already had']];
  const form = h('form', { class: 'stack' },
    device ? labeled('How did you check?', h('select', { name: 'method', required: true }, ways.map(([value, text]) => h('option', { value }, text))), 'Choose what you really did. It is signed and kept, and the site learns it.')
      : h('p', {}, 'To say “it is them”, this browser must be a device of your account, because a device signs what you say: open ', h('a', { href: '#devices' }, 'Devices'), ' and make it one, or answer from another device. You can say no from here.'),
    h('div', { class: 'actions' },
      device ? withHelp(h('button', { type: 'submit' }, 'I checked, it is them'), 'Signs that you made sure who it is, just now, and that they said the four words. It counts for ten minutes and for this request only.') : null,
      refuse('not_them', 'Not them', 'Stops the request at once, whatever others said, and warns the account’s owner that someone may be using their device or account.'),
      refuse('wrong', 'Something is wrong', 'Stops the request at once and warns the owner, for anything else: they sound forced, they do not know about it, or you cannot tell.')));
  form.addEventListener('submit', event => { event.preventDefault(); busy(form, async () => {
    let receipt;
    try { receipt = await device.signStatement({ aud: 'devicebasedauth.org', payload: await identityReceiptPayload(q, { method: field(form, 'method') }) }); }
    catch (error) { flashError(error); return; }
    await send({ decision: 'allow', receipt }, 'Your check is recorded. It counts for ten minutes.');
  }); });
  return h('section', { class: 'card stack', dataset: { identity: invite.id } },
    h('h3', {}, `Is it really ${q.person}?`),
    h('p', {}, 'Someone using the account ', h('strong', {}, q.person), ' wants to ', wants(q), q.resource ? [' on ', h('span', { class: 'mono' }, q.resource)] : null, ` at ${q.audience}`, q.device_name ? `, from “${q.device_name}”` : '', `. They wait until ${new Date(invite.deadline).toLocaleTimeString()} (${relative(Math.floor(invite.deadline / 1000))}).`),
    h('ol', {},
      h('li', {}, 'Meet them, or place a call yourself to a number you already have. Do not use a call or message you received, or a number that came with it.'),
      h('li', {}, 'Ask for the four words. They must be: ', h('strong', { class: 'word-code' }, q.words.join(' ')), '. Do not say them first.'),
      h('li', {}, 'Say what you found. You are not asked whether they should do it.')),
    invite.answered ? h('p', {}, `You said it is them. If you now doubt it, say so while the request waits.`) : null,
    form);
}

/** The questions waiting for this account. Drawn again only when they change, so a half-made answer stays. */
export function identityQuestions(done) {
  const box = h('div', { id: 'identity-questions', class: 'stack' });
  let shown = '[]';
  return { box, show(items) {
    const next = JSON.stringify([!!currentDevice(), items.map(i => [i.id, i.answered])]);
    if (next === shown) return;
    shown = next;
    replace(box, items.length ? [h('h2', {}, 'Is it really them?'), items.map(i => questionCard(i, done))] : null);
  } };
}

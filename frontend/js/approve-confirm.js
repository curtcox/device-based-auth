/**
 * "Require periodic confirmation" (done/additional_gates.md §3.4) on the approval page: the owner
 * may decide that this device works only while one of their gates confirms it every so often.
 * Whoever asked for the device may propose it (^enroll-confirm-proposal), which opens this section
 * filled in; the owner still chooses the gate, and may change or remove it.
 */
import { api } from './api.js';
import { h, replace, field, notice } from './html.js';
import { labeled, checkLabel } from './help.js';

const HOUR = 3600;
const MINUTE = 60;

/** The owner's gate a proposal means: the first it names by id, else by kind. Others are never mentioned. */
function proposedGate(gates, wanted = []) {
  for (const name of wanted) { const gate = gates.find(g => g.id === name) ?? gates.find(g => g.kind === name); if (gate) return gate.id; }
  return null;
}

/** Said when the owner has none of the gates asked for: the one chosen instead may not satisfy the site. */
function unmetNotice(wanted) {
  const kinds = wanted.filter(name => !name.startsWith('gate_')).map(kind => kind === 'webauthn' ? 'a passkey or security key' : kind);
  return h('p', { id: 'confirm-unmet' }, `You have no gate of the kind it asks for${kinds.length ? ` (${kinds.join(' or ')})` : ''}. Add one on the `, h('a', { href: '/app.html#gates', target: '_blank', rel: 'noopener' }, 'Gates page'), ' and reload this page, or choose another below.');
}

function proposalNotice(asker, hours) {
  return notice('info', h('p', { id: 'confirm-proposed' }, h('strong', {}, `${asker ?? 'Whoever asked for this device'} wants it confirmed every ${hours === 1 ? 'hour' : `${hours} hours`}. `),
    'This is filled in below. You choose the gate, and may change or remove it, but the site may then refuse the device.'));
}

/** The section; `proposal` is the request's own `confirm`, if it has one, and `asker` the page that sent it. */
export function confirmSection(proposal = null, asker = null) {
  const hours = (proposal?.every_s ?? 24 * HOUR) / HOUR;
  const select = h('select', { name: 'confirm_gate', id: 'confirm-gate', disabled: true }, h('option', { value: '' }, 'Loading your gates…'));
  const unmet = h('div');
  const section = h('details', { id: 'confirm-section', open: !!proposal }, h('summary', {}, `Require periodic confirmation (${proposal ? 'asked for' : 'optional'})`),
    proposal ? proposalNotice(asker, hours) : null, unmet,
    h('p', { class: 'hint' }, 'The device then works only while one of your gates has confirmed it recently: it asks, the gate approves, and sites check the confirmation, even offline. Each confirmation is charged to this account (see ', h('a', { href: '/pricing.html', target: '_blank', rel: 'noopener' }, 'Pricing'), '). Set up gates on the ', h('a', { href: '/app.html#gates', target: '_blank', rel: 'noopener' }, 'Gates page'), '.'),
    checkLabel(h('input', { type: 'checkbox', name: 'confirm_on', id: 'confirm-on', checked: !!proposal }), ' Require confirmation',
      'Tick to add this requirement; unticked, nothing in this section applies. Once ticked, sites refuse the device whenever it has not been confirmed within the interval below, and it cannot renew its credential until it is.'),
    labeled('Confirmed by', select, 'The gate asked to approve each time the device asks to be confirmed: one you set up on the Gates page, such as another device, an authenticator app or a security key.'),
    h('div', { class: 'row' },
      labeled('Every (hours)', h('input', { name: 'confirm_every', type: 'number', min: '1', max: '168', step: '1', value: String(hours) }),
        'How long each confirmation lasts, 1 to 168 hours (a week). Shorter stops a lost device sooner, but the gate is asked more often, and each confirmation is charged.'),
      labeled('Time to answer (minutes)', h('input', { name: 'confirm_timeout', type: 'number', min: '1', max: '60', step: '1', value: String((proposal?.timeout_s ?? 5 * MINUTE) / MINUTE) }),
        'How long the gate has to answer each time, 1 to 60 minutes, before the choice beside it applies.'),
      labeled('If nobody answers', h('select', { name: 'confirm_on_timeout' }, h('option', { value: 'deny' }, 'refuse'), h('option', { value: 'allow', selected: proposal?.on_timeout === 'allow' }, 'confirm anyway')),
        'Refuse keeps the device unconfirmed until the gate approves. Confirm anyway lets it carry on when nobody answers: convenient, but a lost device then keeps working unless someone denies in time.')));
  api('/api/v1/gates').then(({ items }) => {
    const usable = items.filter(g => (g.state ?? 'active') === 'active');
    replace(select, usable.map(g => h('option', { value: g.id }, `${g.label} (${g.kind})`)));
    const proposed = proposedGate(usable, proposal?.gates);
    if (proposal?.gates && !proposed) replace(unmet, unmetNotice(proposal.gates));
    const wanted = select.dataset.wanted || proposed;
    if (wanted) select.value = wanted;
    select.disabled = false;
  }, () => { replace(select, h('option', { value: '' }, 'Could not load your gates')); });
  return section;
}

/**
 * The confirm block from the form, or null when not asked for. Throws when it is ticked with no
 * gate to do it: approving would otherwise drop the requirement unseen.
 */
export function readConfirm(form) {
  if (!form.elements.confirm_on?.checked) return null;
  const gate = field(form, 'confirm_gate');
  if (!gate) throw new Error('Periodic confirmation is ticked, but your gates have not loaded. Reload this page, or untick “Require confirmation”.');
  const hours = Math.min(168, Math.max(1, Math.round(Number(field(form, 'confirm_every')) || 24)));
  const minutes = Math.min(60, Math.max(1, Math.round(Number(field(form, 'confirm_timeout')) || 5)));
  return { gates: [{ any: [gate], timeout_s: minutes * MINUTE, on_timeout: field(form, 'confirm_on_timeout') }], every_s: hours * HOUR };
}

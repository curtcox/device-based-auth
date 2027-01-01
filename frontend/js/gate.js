/**
 * The gate approval page (task B7, done/additional_gates.md §4.3), opened from a security
 * notice or a site's gate_request.approve_url. The signed link is the URL fragment, so it never
 * reaches server logs or Referer headers. Whoever holds the authenticator app or security key a
 * gate names answers here, signed in or not: the factor is the authentication. Everything shown
 * (device names, actions, resources) is untrusted and goes through h(), which only sets text.
 */
import { api } from './api.js';
import { h, $, replace, badge, notice, dl } from './html.js';
import { signAnswer } from './passkey.js';
import { onAnotherDevice } from './passkey-elsewhere.js';
import { labeled, buttonHelp } from './help.js';
import { errorNotice } from './errors.js';

const link = location.hash.slice(1);
const root = $('#gate-root');
let view = null;

const seconds = n => n % 3600 === 0 ? `${n / 3600} hour${n === 3600 ? '' : 's'}` : n % 60 === 0 ? `${n / 60} minute${n === 60 ? '' : 's'}` : `${n} seconds`;
const KIND = { owner: 'the account owner, from the dashboard', 'dba-device': 'a device, from its own app', totp: 'an authenticator app code', webauthn: 'a security key or passkey', webhook: 'an approval service' };

/**
 * A sign-in, a dashboard device confirming it is the owner, or a new device recovering the account
 * (task B9) shows a two-digit number;
 * the approver types it (number matching, plan §5.1).
 */
const TYPES_NUMBER = new Set(['sign_in', 'reverify', 'recover']);
const NUMBER_LABEL = { sign_in: 'Number shown on the sign-in page ', reverify: 'Number shown on the dashboard ', recover: 'Number shown on the new device ' };
const NUMBER_HINT = { sign_in: 'If you are not signing in right now, deny.', reverify: 'If you did not just ask to confirm it is you, deny.', recover: 'Deny unless you are recovering your account right now, on a device you hold.' };
const APPROVE_HELP = 'Lets the request summarized above go ahead. Approve only if you started it or know who did.';
const DENY_HELP = 'Refuses the request at once; whoever asked is told no. Deny anything you do not recognize.';
const NUMBER_HELP = 'The two-digit number on the screen that asked for this approval. Approving needs it, so you cannot approve a request someone else started by mistake.';
const numberInput = h('input', { id: 'gate-number-input', inputmode: 'numeric', maxlength: 2, pattern: '[0-9]{2}', 'aria-label': 'Number shown on the sign-in page' });

async function answer(entry, gate, decision, proof, status) {
  replace(status, h('span', { class: 'muted' }, 'Sending…'));
  try {
    const number = TYPES_NUMBER.has(view.purpose) && decision === 'allow' ? { number: numberInput.value.trim() } : {};
    view = { ...await api(`/api/v1/gate-links/${encodeURIComponent(link)}/answer`, { method: 'POST', auth: false, body: { entry, gate, decision, ...number, ...proof } }), factors: view.factors };
    render(notice('success', decision === 'allow' ? 'Approved. Thank you.' : 'Denied. The device will be refused.'));
  } catch (error) {
    replace(status, errorNotice(error));
  }
}

async function withKey(entry, gate, decision, status) {
  try {
    const { webauthn } = await signAnswer(view, { entry, gates: [gate], decision });
    await answer(entry, gate.id, decision, { webauthn }, status);
  } catch (error) { replace(status, errorNotice(error)); }
}

function factorForm(entry, gate) {
  const status = h('div', { class: 'gate-status' });
  if (gate.kind === 'totp') {
    const input = h('input', { name: 'code', inputmode: 'numeric', autocomplete: 'one-time-code', pattern: '[0-9]{6}', maxlength: 6, required: true, 'aria-label': `Code from ${gate.label || 'the authenticator app'}` });
    const approve = h('button', { type: 'submit', value: 'allow' }, 'Approve');
    const deny = h('button', { type: 'submit', value: 'deny', class: 'secondary' }, 'Deny');
    const form = h('form', { class: 'row gate-totp' },
      labeled(`Code from “${gate.label || 'authenticator app'}”`, input, 'The 6-digit code this authenticator app shows now. Approve and Deny both need it, and each code works once.'),
      h('div', { class: 'actions' }, approve, deny));
    form.addEventListener('submit', event => { event.preventDefault(); answer(entry, gate.id, event.submitter?.value === 'deny' ? 'deny' : 'allow', { totp: { code: input.value.trim() } }, status); });
    return h('div', {}, form, buttonHelp([[approve, APPROVE_HELP], [deny, DENY_HELP]]), status);
  }
  const approve = h('button', { type: 'button', onclick: () => withKey(entry, gate, 'allow', status) }, 'Approve with security key');
  const deny = h('button', { type: 'button', class: 'secondary', onclick: () => withKey(entry, gate, 'deny', status) }, 'Deny with security key');
  return h('div', {},
    h('p', {}, `Security key “${gate.label || 'security key'}”`),
    h('div', { class: 'actions' }, approve, deny),
    buttonHelp([[approve, `Your browser asks for this key; touching it signs the approval. ${APPROVE_HELP}`], [deny, `Your browser asks for this key; touching it signs the denial. ${DENY_HELP}`]]),
    status, onAnotherDevice(location.href));
}

function entryView(entry, index) {
  const gates = view.factors.entries[index]?.gates || [];
  const open = !entry.outcome && entry.expires_in > 0 && view.status === 'pending';
  const factorGates = gates.filter(g => (g.kind === 'totp' || g.kind === 'webauthn'));
  return h('section', { class: 'gate-entry' },
    entry.wait_remaining_s > 0 ? notice('warn', `Mandatory wait: ${seconds(entry.wait_remaining_s)} remain. Approving cannot shorten it; you can still deny while it runs.`) : null,
    h('h3', {}, view.entries.length > 1 ? `Approval ${index + 1} of ${view.entries.length}` : 'Approval', ' ', badge(entry.outcome === 'allow' ? 'approved' : entry.outcome === 'deny' ? 'denied' : 'pending', entry.outcome ? (entry.outcome === 'allow' ? 'approved' : 'denied') + (entry.by === 'timeout' ? ' (nobody answered)' : '') : 'waiting')),
    entry.on_timeout === 'allow'
      ? notice('warn', h('strong', {}, `Allowed if nobody answers within ${seconds(entry.timeout_s)}.`), ' Denying is the only way to stop it.')
      : h('p', { class: 'muted small' }, `Denied if nobody answers within ${seconds(entry.timeout_s)}.`),
    h('p', {}, 'Any one of these can answer: ', gates.map((g, i) => [i ? ', ' : '', h('strong', {}, g.label || g.id), ` (${KIND[g.kind] || g.kind})`])),
    open && factorGates.length ? factorGates.map(g => factorForm(index, g)) : null,
    open && !factorGates.length ? h('p', { class: 'muted' }, 'This approval is answered from the dashboard or on the approving device, not here.') : null,
    open ? h('p', { class: 'muted small' }, `Time left: about ${seconds(Math.max(1, entry.expires_in))}.`) : null);
}

/** The number the approver types, with its hint (rebuilt each render, so its old hint goes). */
function numberField() {
  numberInput.removeAttribute('aria-describedby');
  return labeled(NUMBER_LABEL[view.purpose].trim(), numberInput, `${NUMBER_HELP} ${NUMBER_HINT[view.purpose]}`, { class: 'gate-number' });
}

function render(banner) {
  if (TYPES_NUMBER.has(view.purpose)) numberInput.setAttribute('aria-label', NUMBER_LABEL[view.purpose].trim());
  replace(root,
    banner || null,
    h('div', { id: 'gate-summary' },
      h('h2', {}, view.device_name || 'Unnamed device', ' ', badge(view.status === 'allowed' ? 'approved' : view.status === 'denied' ? 'denied' : 'pending', view.status)),
      dl([
        ...(view.purpose === 'sign_in' ? [['Wants to', `sign in to ${view.audience}`]]
          : view.purpose === 'reverify' ? [['Wants to', 'confirm it is you, to change account settings on the dashboard']]
          : view.purpose === 'change' ? [['Wants to', view.change.summary], ['Request number', h('strong', { class: 'mono' }, view.number)]]
          : view.purpose === 'recover' ? [['Wants to', 'get into your account after losing every device']]
          : [['Wants to', h('span', { class: 'mono' }, view.action)], ['On', view.resource ? h('span', { class: 'mono' }, view.resource) : 'any resource'], ['At', view.audience], ...(view.extra ? [['Why', 'The site asks for this approval too, beyond what the credential needs']] : []), ['Request number', h('strong', { class: 'mono' }, view.number)]]),
        ['Asked', new Date(view.created_at).toLocaleString()]
      ])),
    TYPES_NUMBER.has(view.purpose) && view.status === 'pending'
      ? numberField()
      : null,
    view.entries.map(entryView));
}

async function load() {
  if (!link) { replace(root, notice('error', 'This page needs the link from your notice or the site that sent you here.')); return; }
  try { view = await api(`/api/v1/gate-links/${encodeURIComponent(link)}`, { auth: false }); }
  catch (error) { replace(root, (error.status === 404 ? notice('error', 'This request is over: it was answered, its time ran out, or the link is wrong.') : errorNotice(error))); return; }
  render();
}

load();

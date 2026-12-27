/** The approvals an owned site asks for, per action and for signing in (spec/evaluation.md §3.8), on the Audiences page. */
import { api } from './api.js';
import { h, usd, notice, splitList } from './html.js';
import { describeGateRequirement, policyRequirements, POLICY_REQUIREMENTS } from '/lib/verify/index.js';
import { state, enc, flash, errorBox, busy, refreshStrip, render, reveal } from './dashboard.js';
import { withHelp, describe, helpId } from './help.js';

const MINUTE_SECONDS = 60;

/** A catalog gate policy in words. */
export function describeGatePolicy(policy) {
  if (!policy?.require && policy?.fail_open !== false) return '—';
  const kinds = policy.all ? `: ${policyRequirements(policy).map(describeGateRequirement).join('; and separately ')}` : policy.kinds ? ` (${policy.kinds.join(', ')})` : '';
  return [policy.require ? `gates required${kinds}` : null, policy.fail_open === false ? 'no allow by timeout' : null].filter(Boolean).join('; ');
}

/** One hint per column and per field of a separate approval, shared by every row's control in it. */
function policyHints() {
  const item = (name, text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', text);
  return {
    require: item('Require gates', 'tick to accept a grant for this action only if it names gates, so someone or something must approve each use. Credentials already issued without such gates are refused for it.'),
    kinds: item('Of kinds', ['with Require gates: the gate kinds that count, comma-separated (', state.config.gate_kinds.join(', '), '). Empty accepts any kind, except in a list of separate approvals, where each says its kinds.']),
    strict: item('No allow by timeout', 'tick to refuse a use that was approved only because nobody answered in time.'),
    several: item('Several approvals', `asks for up to ${POLICY_REQUIREMENTS} separate approvals of each use, each from a gate of its own, such as a security key and a circle. Remove them all to go back to one. Nothing changes until you save.`),
    approvals: item('Approvals', 'how many approvals that gate must collect, up to 5. More than one needs circle, group or identity among its kinds. Empty: one.'),
    people: item('From people', 'how many of those must come from a person and not from software, up to 5. Needs circle or identity among its kinds. Empty: any.'),
    wait: item('Minutes to wait', 'the shortest wait that gate must have before its approval counts, up to 1,440 (a day), so that the owner has time to object. Empty: none.'),
    others: item('Not the owner', 'tick to leave out the account owner’s own vote. Only for the kinds circle, group and identity.')
  };
}

/** The fields of one separate approval. */
function requirementFields(wanted, label, help, remove) {
  const number = (name, text, value, max, step = 1) => h('label', {}, `${text} `, describe(h('input', { type: 'number', class: name, min: 0, max, step, value: value ?? '' }), help[name.slice(4)]));
  return h('div', { class: 'row requirement' },
    h('label', {}, 'Of kinds ', describe(h('input', { class: 'req-kinds', value: (wanted.kinds ?? []).join(', '), placeholder: 'webauthn', spellcheck: 'false', 'aria-label': `Gate kinds for ${label}` }), help.kinds)),
    number('req-approvals', 'Approvals', wanted.approvals, 5), number('req-people', 'From people', wanted.people, 5),
    number('req-wait', 'Minutes to wait', wanted.min_wait_s === undefined ? undefined : wanted.min_wait_s / MINUTE_SECONDS, 1440, 'any'),
    h('label', { class: 'check' }, describe(h('input', { type: 'checkbox', class: 'req-others', checked: !!wanted.others_only }), help.others), 'Not the owner'), h('div', { class: 'actions' }, remove));
}

/** What the fields of one separate approval say; an empty one is left out. */
function readRequirement(box) {
  const value = name => box.querySelector(`.req-${name}`).value.trim();
  const count = (member, name, times = 1) => value(name) === '' ? {} : { [member]: Math.round(Number(value(name)) * times) };
  return { kinds: splitList(value('kinds')), ...count('approvals', 'approvals'), ...count('people', 'people'), ...count('min_wait_s', 'wait', MINUTE_SECONDS),
    ...(box.querySelector('.req-others').checked ? { others_only: true } : {}) };
}

/** The table rows of one action (or of signing in, whose `key` is empty): its policy, and below it the separate approvals, if it asks for several. */
function policyRows(key, label, policy, help) {
  const require = describe(h('input', { type: 'checkbox', class: 'policy-require', checked: !!policy?.require, 'aria-label': `Require gates for ${label}` }), help.require);
  const kinds = describe(h('input', { class: 'policy-kinds', value: (policy?.kinds || []).join(', '), placeholder: 'any kind', spellcheck: 'false', 'aria-label': `Gate kinds for ${label}` }), help.kinds);
  const said = h('span', { class: 'small' }, policy?.all ? describeGatePolicy({ ...policy, fail_open: true }) : 'The separate approvals below.');
  const list = h('div', { class: 'stack' });
  const button = (text, act) => describe(h('button', { type: 'button', class: 'secondary small', 'aria-label': `${text}: ${label}`, onclick: act }, text), help.several);
  const add = button('Add an approval', () => addRequirement({}));
  const several = button('Several approvals', () => { require.checked = true; addRequirement({ kinds: splitList(kinds.value) }); addRequirement({}); });
  const below = h('tr', { class: 'separate-approvals' }, h('td', { colspan: 4 }, list, h('div', { class: 'actions' }, add)));
  const show = () => {
    const many = list.childElementCount > 0;
    below.hidden = !many; said.hidden = !many; kinds.hidden = many; several.hidden = many;
    add.hidden = list.childElementCount >= POLICY_REQUIREMENTS;
  };
  const addRequirement = wanted => {
    const box = requirementFields(wanted, `an approval of ${label}`, help, button('Remove', () => { box.remove(); show(); }));
    list.append(box); show();
  };
  (policy?.all ?? []).forEach(addRequirement); show();
  const row = h('tr', { dataset: { key } }, h('td', {}, key ? h('code', {}, key) : label), h('td', {}, require), h('td', {}, kinds, said, ' ', several),
    h('td', {}, describe(h('input', { type: 'checkbox', class: 'policy-strict', checked: policy?.fail_open === false, 'aria-label': `Refuse allow by timeout for ${label}` }), help.strict)));
  return [row, below];
}

/** The policy a row and the separate approvals under it say, or null when it asks for nothing. */
function readPolicy(row) {
  const require = row.querySelector('.policy-require').checked;
  const all = [...row.nextElementSibling.querySelectorAll('.requirement')].map(readRequirement);
  const kinds = all.length ? [] : splitList(row.querySelector('.policy-kinds').value);
  const policy = { ...(require ? { require: true } : {}), ...(require && kinds.length ? { kinds } : {}), ...(require && all.length ? { all } : {}), ...(row.querySelector('.policy-strict').checked ? { fail_open: false } : {}) };
  return Object.keys(policy).length ? policy : null;
}

/**
 * Gate policies for a site the owner registered: per catalog action, and for signing in. Each row
 * requires gates, optionally of some kinds or several separate ones, and refuses approvals that
 * passed by timeout. They apply at once, also to credentials issued before (task B7 G3).
 */
export function sitePolicies(audience) {
  const out = h('div', {});
  const help = policyHints();
  const rows = [...(audience.catalog || []).map(c => policyRows(c.action, c.action, c.gates, help)), policyRows('', 'Signing in (OpenID Connect)', audience.sign_in_gates, help)];
  const form = h('details', { class: 'gate-policies' }, h('summary', {}, 'Gate policies'),
    h('p', { class: 'hint' }, 'Require that grants for an action name gates (an approval from the owner, a phone, a security key…), optionally of certain kinds or several separate ones, and refuse approvals that passed only because nobody answered. Policies apply at once, also to credentials already issued; offline verifiers that load your catalog deny those actions with online_required.'),
    h('ul', { class: 'button-help' }, Object.values(help)),
    h('table', {}, h('thead', {}, h('tr', {}, h('th', {}, 'Action'), h('th', {}, 'Require gates'), h('th', {}, 'Of kinds'), h('th', {}, 'No allow by timeout'))), h('tbody', {}, rows)),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'button', class: 'save-policies' }, `Save for ${usd(state.config.prices.audience)}`),
      `Saves every row at once. Takes effect immediately for all credentials, including ones already issued: uses that no longer meet a policy are refused. Charges ${usd(state.config.prices.audience)}.`)), out);
  form.querySelector('.save-policies').addEventListener('click', () => busy(form, async () => {
    const policies = new Map([...form.querySelectorAll('tr[data-key]')].map(tr => [tr.dataset.key, readPolicy(tr)]));
    const vague = [...policies].find(([, policy]) => policy?.all?.some(wanted => !wanted.kinds.length));
    if (vague) { reveal(out, notice('error', `Say which kinds of gate count for each approval of ${vague[0] || 'signing in'}.`)); return; }
    const catalog = (audience.catalog || []).map(c => ({ action: c.action, description: c.description, ...(policies.get(c.action) ? { gates: policies.get(c.action) } : {}) }));
    try {
      await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: { catalog, sign_in_gates: policies.get('') } });
      flash('success', `Gate policies for ${audience.name} saved.`); await refreshStrip(); await render();
    } catch (error) { reveal(out, errorBox(error)); }
  }));
  return form;
}

/**
 * What the sites require before they accept a grant (spec/evaluation.md §3.8), on the approval
 * page: each requirement in words, whether the grants meet it, and the owner's gates that would.
 * The owner may add gates and never drop a requirement, so without them the site would refuse.
 */
import { api } from './api.js';
import { h, replace, notice } from './html.js';
import { labeled, withHelp } from './help.js';
import { describeGateRequirement, gateFact, grantGates, holdToGatePolicy, policyRequirements } from '/lib/verify/index.js';

/** The policies the grants' actions have: [{ action, grant (its index), policy }]. Named actions only, as when the credential is issued. */
function requiredBy(grants, audiences) {
  const policies = new Map(audiences.flatMap(a => (a.actions || []).filter(c => c.gates?.require).map(c => [c.action, c.gates])));
  return grants.flatMap((grant, index) => (Array.isArray(grant?.actions) ? grant.actions : []).filter(action => policies.has(action)).map(action => ({ action, grant: index, policy: policies.get(action) })));
}

const entriesOf = grant => { try { return grantGates(grant) ?? []; } catch { return []; } };

/** `grant` with a gate entry added for each requirement it does not meet yet, from the gates chosen for them. */
function withGates(grant, policy, chosen, gateOf) {
  const entries = entriesOf(grant).map(entry => ({ ...entry }));
  for (let held = holdToGatePolicy(entries, policy, gateOf); held.unmet !== undefined; held = holdToGatePolicy(entries, policy, gateOf)) {
    const before = held.unmet;
    entries.push({ any: [chosen[before]] });
    const after = holdToGatePolicy(entries, policy, gateOf).unmet;
    if (after !== undefined && after <= before) return null;
  }
  const { step_up: _stepUp, ...require } = grant.require ?? {};
  return { ...grant, require: { ...require, gates: entries } };
}

/**
 * @param {Array<{ actions?: object[] }>} audiences the request's sites, with their action catalogs
 * @param {(grants: object[]) => void} change puts edited grants in the form
 * @returns {{ element: HTMLElement, show: (grants: object[] | null) => void }}
 */
export function siteGates(audiences, change) {
  const element = h('div', { id: 'site-gates' });
  let gates = null; let grants = null; let failed = false;
  const gateOf = id => gateFact(gates?.find(g => g.id === id && (g.state ?? 'active') === 'active'));

  /** The choices for one requirement: the owner's gates that meet it, or where to get one. */
  function choice(wanted, i) {
    const text = `${i + 1}. ${describeGateRequirement(wanted)}`;
    const fits = gates.filter(g => gateOf(g.id) && holdToGatePolicy([{ any: [g.id] }], { all: [{ kinds: [g.kind], ...wanted }] }, gateOf).met);
    if (!fits.length) return { row: h('p', {}, text, '. You have no such gate. Set one up on the ', h('a', { href: '/app.html#gates', target: '_blank', rel: 'noopener' }, 'Gates page'), ' and reload this page.') };
    const select = h('select', {}, fits.map(g => h('option', { value: g.id }, `${g.label} (${g.kind})`)));
    return { select, row: labeled(text, select, 'Your gates that this site accepts here. The one you choose is asked each time the device does this.') };
  }

  function panel({ action, grant, policy }) {
    const held = holdToGatePolicy(entriesOf(grants[grant]), policy, gateOf);
    const title = h('p', {}, h('code', {}, action), policy.all?.length > 1 ? ' needs a separate approval for each of these:' : ' needs an approval from:');
    if (held.met) return h('div', { class: 'site-gate', dataset: { met: 'true' } }, title, h('ul', {}, policyRequirements(policy).map(r => h('li', {}, describeGateRequirement(r)))), h('p', { class: 'small' }, 'The grants name gates for it.'));
    const choices = policyRequirements(policy).map(choice);
    const problem = h('p', { class: 'problems', role: 'alert' });
    const add = () => {
      const edited = withGates(grants[grant], policy, choices.map(c => c.select.value), gateOf);
      if (!edited) replace(problem, 'Each requirement needs a gate of its own. Choose different ones, or set up another on the Gates page.');
      else change(grants.map((g, i) => i === grant ? edited : g));
    };
    return h('div', { class: 'site-gate stack', dataset: { met: 'false' } }, title, choices.map(c => c.row),
      choices.every(c => c.select) ? withHelp(h('button', { type: 'button', class: 'secondary', onclick: add }, 'Add these gates'), 'Writes the gates into the grants below, so the site accepts them. Nothing is approved or charged yet.') : null, problem);
  }

  function draw() {
    const required = grants && gates ? requiredBy(grants, audiences) : [];
    if (failed) replace(element, notice('warn', 'Your gates could not be loaded, so this page cannot say whether the grants meet what the sites require.'));
    else replace(element, required.length ? [h('h4', {}, 'Approvals the sites require'), h('p', { class: 'hint' }, 'Without these the site refuses the device for that action.'), required.map(panel)] : null);
  }
  if (audiences.some(a => a.actions?.some(c => c.gates?.require))) api('/api/v1/gates').then(({ items }) => { gates = items; draw(); }, () => { failed = true; draw(); });
  return { element, show: next => { grants = next; draw(); } };
}

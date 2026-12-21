/**
 * Where sign-ins work (network plan §9, done/signin_latency.md): the Gates page section that sets
 * the account's sign-in network rules, by default or per site: address ranges, the account's own
 * address lists and a round-trip limit. A Sign in with devicebasedauth.org from anywhere else, or
 * too slow, is refused and the site hears access_denied.
 */
import { api } from './api.js';
import { h, table } from './html.js';
import { flash, busy, render, state, flashError } from './dashboard.js';
import { labeled, withHelp, hint, describe as describeControl } from './help.js';
import { networkOf } from '/lib/verify/index.js';

/** The rule's parts in words, for the table. */
function describe(rule) {
  const a = rule.client.addresses || {}; const l = rule.client.latency;
  const parts = [...(a.cidrs || []), ...(a.lists || []).map(x => `list ${x.id}`), ...(a.dns?.names || []).map(n => `host ${n}`)];
  return [parts.length ? parts.join(', ') : 'any address', l ? `within ${l.max_rtt_ms} ms (${l.samples} sample${l.samples === 1 ? '' : 's'})` : '—'];
}

/** The Gates page's section for site sign-in rules. */
export async function signInNetSection(signIn, session, lists) {
  const net = signIn.net || {};
  const audiences = net.audiences || {};
  const here = session.address ?? null;
  const save = async (change, what) => {
    try {
      const r = await api('/api/v1/settings/sign-in-gates', { method: 'PUT', body: { net: change } });
      if (r.status === 'pending') flash('info', `Widening this rule waits for that site's sign-in gates (request ${r.gate_request.id}, number ${r.gate_request.number ?? '—'}). Save again once they approve.`);
      else { flash('success', what); await render(); }
    } catch (error) { flashError(error); }
  };
  const removeHint = hint(h('strong', {}, 'Remove'), ': deletes that rule. Sign-ins it covered then follow the default rule, or work from anywhere if there is none. Removing one waits for that site\'s sign-in gates, if it has any; save again once they approve.');
  const removeButton = site => describeControl(h('button', { type: 'button', class: 'link', onclick: remove(site) }, 'Remove'), removeHint);
  const remove = site => () => save(site === null ? { default: null } : { audiences: Object.fromEntries(Object.entries(audiences).filter(([s]) => s !== site)) }, `Removed the sign-in rule for ${site ?? 'every site'}.`);
  const rows = [
    ...(net.default ? [[h('em', {}, 'Every site without its own rule'), ...describe(net.default), removeButton(null)]] : []),
    ...Object.entries(audiences).map(([site, rule]) => [h('span', { class: 'mono' }, site), ...(rule ? describe(rule) : ['no rule (overrides the default)', '—']), removeButton(site)])
  ];

  const site = h('input', { name: 'site', placeholder: 'hashbin.org (empty: every site)', maxlength: 253, spellcheck: 'false' });
  const cidrs = h('textarea', { name: 'cidrs', rows: 3, spellcheck: 'false', placeholder: '203.0.113.0/24' });
  const boxes = lists.items.map(l => ({ l, box: h('input', { type: 'checkbox', name: 'list', value: l.id }) }));
  const rtt = h('input', { name: 'max_rtt_ms', type: 'number', min: 1, max: 5000, placeholder: 'no limit' });
  const samples = h('select', { name: 'samples' }, h('option', { value: '1' }, '1 sample'), h('option', { value: '2' }, '2 samples (best of)'));
  const addHere = h('button', { type: 'button', class: 'secondary small', disabled: !networkOf(here) }, `Add this network (${networkOf(here) ?? 'unknown'})`);
  addHere.addEventListener('click', () => { const n = networkOf(here); if (n && !cidrs.value.split(/\s+/).includes(n)) cidrs.value = [cidrs.value.trim(), n].filter(Boolean).join('\n'); });
  const prices = state.config?.prices || {};
  const listsHint = hint('Sign-ins from addresses in a ticked list are allowed too, following the list as it stands. While a rule names a list, the list cannot be edited, and deleting it takes its addresses out of the rule.');
  const form = h('form', { class: 'stack', id: 'sign-in-net-form' },
    labeled('Site', site, 'The site you sign in to, as it names itself (for example hashbin.org). Leave it empty to set the default rule, for every site without its own.'),
    labeled('Address ranges', cidrs, 'Where sign-ins may come from: one CIDR range per line. Leave it empty, with no list ticked, to allow any address and limit only the round trip.'),
    h('div', { class: 'row' }, withHelp(addHere, 'Adds the network you are on now (its /24, or /64 for IPv6) to the ranges above. Nothing is saved until you press Save.')),
    boxes.length ? h('fieldset', {}, h('legend', {}, 'Address lists'), listsHint, boxes.map(({ l, box }) => h('label', { class: 'check' }, describeControl(box, listsHint), ` ${l.name}`))) : null,
    labeled('Round trip at most (ms)', rtt, `The slowest round trip to devicebasedauth.org a sign-in may take, timed on the consent page; a browser can seem slower but never faster, so a low limit refuses sign-ins relayed from far away. Empty for no limit. A timed sign-in costs the site ${prices.login_timed ?? 20} µ$ instead of ${prices.login ?? 18}.`),
    labeled('Samples', samples, 'With a round-trip limit: how many times a sign-in may be timed; the best time counts, so two forgive one slow moment.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save sign-in rule'), 'Saves the rule, replacing any rule the site (or the default) had. A stricter rule applies at once; a wider one waits for that site\'s sign-in gates, if it has any. A sign-in from outside it is refused and the site is told access_denied. It does not affect this dashboard.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const name = site.value.trim().toLowerCase();
    const ranges = cidrs.value.split(/\s+/).filter(Boolean);
    const chosen = boxes.filter(b => b.box.checked).map(({ l }) => ({ id: l.id, uri: l.uri }));
    const limit = Number(rtt.value);
    if (!ranges.length && !chosen.length && !limit) { flash('error', 'Name a range, a list or a round-trip limit.'); return; }
    const rule = { client: {
      ...(ranges.length || chosen.length ? { addresses: { ...(ranges.length ? { cidrs: ranges } : {}), ...(chosen.length ? { lists: chosen } : {}) } } : {}),
      ...(limit ? { latency: { max_rtt_ms: limit, samples: Number(samples.value) } } : {})
    } };
    busy(form, () => save(name ? { audiences: { ...audiences, [name]: rule } } : { default: rule }, `Saved: sign-ins to ${name || 'every site'} now follow this rule.`));
  });
  return [
    h('h3', { id: 'sign-in-net' }, 'Where sign-ins work'),
    h('p', { class: 'muted small' }, 'A Sign in with devicebasedauth.org from outside these networks, or slower than the limit, is refused, and the site is told access_denied. Tightening a rule applies at once; widening or removing one waits for that site\'s sign-in gates. Saving a site\'s rule replaces that site\'s rule.'),
    rows.length ? [h('p', { class: 'small muted' }, removeHint), table(['Site', 'Addresses', 'Round trip', ''], rows, { id: 'sign-in-net-rules' })] : h('p', { class: 'muted small' }, 'No sign-in rules: sign-ins work from anywhere.'),
    form
  ];
}

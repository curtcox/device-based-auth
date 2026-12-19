/**
 * The dashboard's own network rule (done/dashboard_net_rule.md, DN2): the section on the Gates page
 * that sets `net.dashboard`, and the page a session sees from outside it.
 */
import { api } from './api.js';
import { h, notice, table } from './html.js';
import { flash, flashError, busy, refreshStrip, render } from './dashboard.js';
import { pageIntro, labeled, withHelp, hint, describe } from './help.js';

/** The network an address is in, as a rule would name it: /24 for IPv4, /64 for IPv6. */
export function networkOf(address) {
  if (typeof address !== 'string' || !address) return null;
  if (!address.includes(':')) {
    const parts = address.split('.');
    return parts.length === 4 ? `${parts.slice(0, 3).join('.')}.0/24` : null;
  }
  // Expand "::" so the first four groups are known, then keep them.
  const [head, tail = ''] = address.split('::');
  const a = head ? head.split(':') : []; const b = tail ? tail.split(':') : [];
  const groups = [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b];
  return groups.length === 8 ? `${groups.slice(0, 4).map(g => g.toLowerCase().replace(/^0+(?=.)/, '')).join(':')}::/64` : null;
}

const when = ms => new Date(ms).toLocaleString();

/** The Gates page's section: where this dashboard may be used from. */
export async function dashboardNetSection(signIn) {
  const [session, lists] = await Promise.all([api('/api/v1/session'), api('/api/v1/address-lists').catch(() => ({ items: [] }))]);
  const rule = signIn.net?.dashboard?.client.addresses ?? null;
  const here = session.address ?? null;
  const cidrs = h('textarea', { name: 'cidrs', rows: 4, spellcheck: 'false', placeholder: '203.0.113.0/24\n2001:db8:1::/48', value: (rule?.cidrs || []).join('\n') });
  const named = new Set((rule?.lists || []).map(l => l.id));
  const boxes = lists.items.map(l => ({ l, box: h('input', { type: 'checkbox', name: 'list', value: l.id, checked: named.has(l.id) }) }));
  const addHere = h('button', { type: 'button', class: 'secondary small', disabled: !networkOf(here) }, `Add this network (${networkOf(here) ?? 'unknown'})`);
  addHere.addEventListener('click', () => {
    const net = networkOf(here);
    if (net && !cidrs.value.split(/\s+/).includes(net)) cidrs.value = [cidrs.value.trim(), net].filter(Boolean).join('\n');
  });
  const save = async (body, confirmed = false) => {
    try {
      const r = await api('/api/v1/settings/sign-in-gates', { method: 'PUT', body: { ...body, ...(confirmed ? { confirm_excludes_me: true } : {}) } });
      if (r.status === 'pending') flash('info', `Widening this rule waits for your dashboard gate (request ${r.gate_request.id}, number ${r.gate_request.number ?? '—'}). Save again once it approves.`);
      else { flash('success', body.net.dashboard ? 'Saved: the dashboard now answers only from these networks.' : 'Removed the dashboard network rule.'); await render(); }
    } catch (error) {
      if (error.code === 'net_rule_excludes_you' && window.confirm(`This rule does not include the address you are using now (${error.details?.address ?? here ?? 'unknown'}). Your next dashboard request from here would be refused until you use a recovery code. Save it anyway?`)) return save(body, true);
      flashError(error, () => save(body, confirmed));
    }
  };
  const listsHint = hint('Addresses in a ticked list may use the dashboard too, following the list as it stands. While this rule names a list, the list cannot be edited, and deleting it takes its addresses out of the rule.');
  const remove = rule ? h('button', { type: 'button', class: 'secondary', id: 'dashboard-net-remove', onclick: () => busy(form, () => save({ net: { dashboard: null } })) }, 'Remove the rule') : null;
  const form = h('form', { class: 'stack', id: 'dashboard-net-form' },
    labeled('Address ranges', cidrs, 'Where this dashboard may be used from: one CIDR range per line, such as 203.0.113.0/24 or 2001:db8::/48. Leave it empty to use only the address lists below.'),
    h('div', { class: 'row' }, withHelp(addHere, 'Adds the network you are on now (its /24, or /64 for IPv6) to the ranges above. Nothing is saved until you press Save.')),
    boxes.length ? h('fieldset', {}, h('legend', {}, 'Address lists'), listsHint, boxes.map(({ l, box }) => h('label', { class: 'check' }, describe(box, listsHint), ` ${l.name}`))) : h('p', { class: 'muted small' }, 'No address lists yet (make them on the Address lists page).'),
    h('div', { class: 'actions' },
      withHelp(h('button', { type: 'submit' }, 'Save dashboard networks'), [h('strong', {}, 'Can lock you out: '), 'from then on, signed-in dashboard requests from any other address are refused, even to revoke something, for browser sessions and dashboard devices alike (API keys keep working). If the rule leaves out the address you are using now, you are asked first, and saying yes shuts this browser out until you use a recovery code. Needs recovery codes and a recent sign-in.']),
      remove ? withHelp(remove, 'Lets the dashboard be used from any address again. If you have a dashboard sign-in gate, it must approve first; save again once it has.') : null));
  form.addEventListener('submit', event => {
    event.preventDefault();
    const ranges = cidrs.value.split(/\s+/).filter(Boolean);
    const chosen = boxes.filter(b => b.box.checked).map(({ l }) => ({ id: l.id, uri: l.uri }));
    if (!ranges.length && !chosen.length) { flash('error', 'Name at least one range or list, or remove the rule.'); return; }
    busy(form, () => save({ net: { dashboard: { client: { addresses: { ...(ranges.length ? { cidrs: ranges } : {}), ...(chosen.length ? { lists: chosen } : {}) } } } } }));
  });
  const denials = session.dashboard_net_denials || [];
  return [
    h('h3', { id: 'dashboard-net' }, 'Where this dashboard works'),
    h('p', { class: 'muted small' }, 'With a rule here, signed-in dashboard requests from any other address are refused, even with a valid session: a stolen session is no use elsewhere. API keys are not affected. Recovery codes are needed first; one lets a session in from elsewhere for an hour. Widening the rule waits for your dashboard gate, if you have one. ', h('a', { href: '/docs/networks.html#dashboard-net' }, 'How it works')),
    h('p', {}, 'You are using this dashboard from ', h('strong', { class: 'mono', id: 'dashboard-net-address' }, here ?? 'an unknown address'), rule ? (session.dashboard_net === 'ok' ? ', inside the rule.' : ', outside the rule (a recovery code let you in).') : '. No rule is set.'),
    form,
    denials.length ? [h('h4', {}, 'Refused requests'), table(['When', 'From'], denials.map(d => [when(d.at), h('span', { class: 'mono' }, d.address)]), { id: 'dashboard-net-denials' })] : null
  ];
}

/** The page a session sees from outside the dashboard's network rule: its address, and a recovery code. */
export function netLockView(error) {
  const address = error?.details?.address ?? null;
  const code = h('input', { name: 'recovery', autocomplete: 'off', 'aria-label': 'Recovery code', placeholder: 'XXXX-XXXX-XXXX' });
  const recover = h('form', { class: 'row', id: 'net-recovery-form' },
    labeled('Recovery code', code, 'One of the codes you made on the Gates page; case and dashes do not matter. Each code works once.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit', class: 'secondary' }, 'Use recovery code'), 'Uses up the code and lets this session in from here for one hour. The use is announced to your browsers. Without a code left, you can get back in only from an allowed network.')));
  recover.addEventListener('submit', async event => {
    event.preventDefault();
    try {
      const r = await api('/api/v1/session/recover', { method: 'POST', body: { code: code.value.trim() } });
      flash('warn', `Opened for an hour with a recovery code; ${r.recovery_codes_left} left. Change the rule on the Gates page if you need this network, and make new codes soon.`);
      await refreshStrip(); await render();
    } catch (e) { flash('error', e.message); }
  });
  return [
    h('h1', {}, 'Not from this network'),
    notice('warn', h('p', {}, 'Your account allows its dashboard only from the networks you set. This request came from ', h('strong', { class: 'mono', id: 'net-lock-address' }, address ?? 'an unknown address'), '.')),
    pageIntro({
      what: 'This dashboard is closed to you here: open this session for an hour with one of your recovery codes, or use the dashboard from an allowed network.',
      why: 'You set a rule (Gates page, "Where this dashboard works") so that a session used from anywhere else is refused. If this is you on a new network, a recovery code lets you in and change the rule. If it is not you, do nothing: the session stays shut out here.',
      more: h('p', {}, 'Refused requests are listed under the rule, and the first one from a new address is announced to your browsers. API keys are not affected. ', h('a', { href: '/docs/networks.html#dashboard-net' }, 'How the dashboard network rule works'), '.')
    }),
    recover
  ];
}

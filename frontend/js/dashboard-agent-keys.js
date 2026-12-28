/**
 * The Agent keys section of the API keys page (task B17 VX9, AN5/OA5): dbag_ keys that let a
 * hosted agent (Claude Managed Agents, the Responses API, Codex cloud) use the gateway connector
 * /mcp/all with the site actions chosen here. Creating one needs a recent sign-in, so only the
 * dashboard can; revoking one is revoking its credential.
 */
import { api } from './api.js';
import { h, $, usd, date, copyButton, badge, notice, table, field } from './html.js';
import { state, enc, flash, errorBox, confirmButton, busy, render, refreshStrip, flashError, reveal } from './dashboard.js';
import { appWebsitesField, registersApps } from './app-websites.js';
import { labeled, checkLabel, withHelp, hint, describe } from './help.js';

/** Sites an agent key can reach: the first-party sites behind the gateway. */
const SITES = ['hashbin.org', 'cronly.org', 'subetha.us'];

/** The section: the list (renew, revoke) and the create form, the new key shown once. */
export async function agentKeysSection() {
  const [data, ...sites] = await Promise.all([api('/api/v1/agent-keys'), ...SITES.map(name => api(`/api/v1/audiences/${enc(name)}`, { auth: false }))]);
  const created = h('div', { id: 'new-agent-key' });
  const actionsHelp = h('p', { class: 'hint' }, 'Tick each action the agent may take at that site, and nothing more: the key can do all of them for your account.');
  const websites = appWebsitesField('The agent', { needed: true });
  const form = h('form', { class: 'stack', id: 'agent-key-form' },
    labeled('Agent key name', h('input', { name: 'name', value: 'Hosted agent', maxlength: 80, required: true }),
      'A label for the agent that uses it. It names the key here, under Credentials and in your security notices.'),
    actionsHelp,
    sites.map(site => h('fieldset', {}, h('legend', {}, site.name),
      (site.catalog || []).filter(e => !e.action.endsWith(':session')).map(e =>
        checkLabel(describe(h('input', { type: 'checkbox', name: 'action', value: e.action, checked: e.service === true }), actionsHelp), h('code', {}, e.action), e.description || `An action at ${site.name}.`)))),
    websites.el,
    labeled('Valid for (days)', h('input', { name: 'days', type: 'number', min: 1, max: 90, step: 1, value: 30, required: true }),
      'How long the key works, 1 to 90 days. Renew it before then to keep the agent running.'),
    labeled('Monthly spending cap (USD, empty for none)', h('input', { name: 'cap', type: 'number', min: 0.000001, max: 1000, step: 'any', placeholder: 'e.g. 5' }),
      'The most this key\'s gateway charges may add up to in a calendar month (UTC). At the cap its calls are refused until the next month. Empty means no cap.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Create agent key for ${usd(state.config.prices.issue)}`),
      `Charges ${usd(state.config.prices.issue)} and shows the key once; only a digest is kept. It needs a recent sign-in and is announced in your security notices.`),
    h('span', { class: 'muted small' }, `Each renewal costs ${usd(state.config.prices.renew)}; each gateway call is paid from your balance.`)));
  const chosen = () => [...form.querySelectorAll('input[name="action"]:checked')].map(i => i.value);
  const showWebsites = () => { websites.el.hidden = !chosen().some(registersApps); };
  form.addEventListener('change', showWebsites); showWebsites();
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const actions = chosen();
      if (!actions.length) { reveal(created, notice('error', 'Choose at least one action.')); return; }
      try {
        const named = actions.some(registersApps) ? websites.read() : {};
        const key = await api('/api/v1/agent-keys', { method: 'POST', body: { name: field(form, 'name'), actions, ...named, days: Number(field(form, 'days')), ...(field(form, 'cap') ? { monthly_cap_microdollars: Math.round(Number(field(form, 'cap')) * 1_000_000) } : {}) } });
        await render();
        refreshStrip();
        reveal($('#new-agent-key'), notice('warn', h('p', {}, h('strong', {}, 'Copy this agent key now. '), 'It is shown once and only its digest is stored.'),
          h('div', { class: 'secret', id: 'agent-key-secret' }, key.key), h('div', { class: 'actions' }, withHelp(copyButton('Copy agent key', () => key.key), 'Copies the key, to paste into the agent\'s connector settings. Keep it secret; it cannot be shown again.')),
          h('p', { class: 'small' }, 'Give it to the agent as ', h('code', {}, 'Authorization: Bearer <key>'), ' for the MCP server ', h('code', {}, key.gateway), '. It works only there.')));
      } catch (error) { reveal(created, errorBox(error)); }
    });
  });
  const rowHelp = hint(h('strong', {}, 'Renew'), `: extends the key to 30 days from now for ${usd(state.config.prices.renew)}; the key itself does not change, so the agent needs no update. `,
    h('strong', {}, 'Revoke'), ': the gateway refuses the key at once, and site tokens it exchanged stop within minutes. Free, and it cannot be undone: give the agent a new key.');
  const rows = data.items.map(k => [
    h('strong', {}, k.name), [h('span', { class: 'mono small' }, k.actions.join(' ')), k.app_websites ? h('span', { class: 'muted small' }, ` (apps on ${k.app_websites.join(', ')})`) : null], k.cap_microdollars === null ? [usd(k.spent_this_month_microdollars), h('span', { class: 'muted small' }, ' (no cap)')] : `${usd(k.spent_this_month_microdollars)} of ${usd(k.cap_microdollars)}`, date(k.expires_at, true),
    k.revoked_at ? badge('revoked') : !k.live ? badge('expired') : h('div', { class: 'actions' },
      h('button', { type: 'button', class: 'secondary small', onclick: event => busy(event.currentTarget.parentElement, async () => {
        try {
          await api(`/api/v1/agent-keys/${enc(k.cid)}/renew`, { method: 'POST', body: {} });
          await render();
          flash('success', `Renewed ${k.name} for 30 days.`);
        } catch (error) { flashError(error); }
      }), 'aria-describedby': rowHelp.id }, `Renew (${usd(state.config.prices.renew)})`),
      confirmButton('Revoke', `Revoke agent key “${k.name}”? Agents using it stop within minutes.`, async () => {
        await api(`/api/v1/credentials/${enc(k.cid)}`, { method: 'DELETE' });
        flash('success', `Revoked ${k.name}.`); await render();
      }, { describedBy: rowHelp }))
  ]);
  return [
    h('h2', { id: 'agent-keys' }, 'Agent keys'),
    h('p', { class: 'muted' }, ['Keys for hosted agents that cannot hold a device key or go through an OAuth sign-in. An agent key works only at the gateway connector, only for the site actions you choose, stops at its monthly cap, and expires unless renewed. ', h('a', { href: '/docs/agents.html' }, 'Setup for Codex cloud and Managed Agents'), '.']),
    created,
    rows.length ? [h('p', { class: 'small' }, rowHelp), table(['Name', 'Actions', 'Spent this month', 'Expires', ''], rows)] : h('p', { class: 'muted' }, 'No agent keys yet.'),
    h('h3', {}, 'Create an agent key'), form
  ];
}

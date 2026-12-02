/**
 * The Registered clients section of the API keys page (STATUS B17 VX6, MS §10.1): confidential
 * OAuth clients for products that ask an admin for a client id and secret (Teams Developer Portal,
 * Copilot Studio manual mode, Power Platform connectors, Gemini Enterprise, Looker Studio). The
 * secret is shown once; the list is a memo, and a connection made with a client is revoked under
 * Credentials like any other connector.
 */
import { api } from './api.js';
import { h, $, replace, date, copyButton, badge, notice, table, field, splitList, dl } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render } from './dashboard.js';

/** The section: the list (forget) and the register form, the new secret shown once. */
export async function oauthClientsSection() {
  const data = await api('/api/v1/oauth-clients');
  const presets = new Map(data.presets.map(p => [p.id, p]));
  const created = h('div', { id: 'new-oauth-client' });
  const hint = h('p', { class: 'hint', id: 'oauth-client-hint' });
  const redirects = h('textarea', { name: 'redirect_uris', rows: 2, placeholder: 'One redirect URL per line' });
  const select = h('select', { name: 'preset' }, data.presets.map(p => h('option', { value: p.id }, p.vendor ? `${p.name} (${p.vendor})` : p.name)));
  const showPreset = () => {
    const p = presets.get(select.value);
    redirects.value = p.exact ? p.exact.join('\n') : '';
    redirects.readOnly = Boolean(p.exact);
    replace(hint, p.use, '. ', p.exact ? 'Its redirect is filled in.' : p.prefix ? ['Paste the redirect URL the product shows you; it starts with ', h('code', {}, p.prefix), p.suffix ? [' and ends with ', h('code', {}, p.suffix)] : null, '.'] : p.example ? ['Paste the redirect URL the product shows you (for example ', h('code', {}, p.example), ').'] : 'Any https redirect URL.',
      p.verified === false ? ' This redirect is from the vendor\'s documentation and has not been checked live yet.' : '');
  };
  const resource = h('select', { name: 'resource', id: 'oauth-client-resource' },
    h('option', { value: '' }, 'Not set: what each request names (devicebasedauth.org if none)'),
    Object.entries(data.endpoints.resources).map(([key, url]) => h('option', { value: url }, key === 'mcp' ? 'devicebasedauth.org' : key === 'gateway' ? 'Every site, through the gateway' : key)));
  select.addEventListener('change', showPreset);
  showPreset();
  const form = h('form', { class: 'stack', id: 'oauth-client-form' },
    h('label', {}, 'Product', select), hint,
    h('label', {}, 'Name shown on the consent screen', h('input', { name: 'name', value: 'Copilot agent', maxlength: 80, required: true })),
    h('label', {}, 'Redirect URLs', redirects),
    h('label', {}, 'Connects to', resource),
    h('p', { class: 'hint' }, 'Used when the product does not say which server it wants (Power Platform connectors never do). A product that sends its own resource gets that one.'),
    h('label', {}, 'Client authentication', h('select', { name: 'method' }, h('option', { value: 'client_secret_post' }, 'Secret in the request body (client_secret_post)'), h('option', { value: 'client_secret_basic' }, 'HTTP Basic (client_secret_basic)'))),
    h('div', { class: 'actions' }, h('button', { type: 'submit' }, 'Register client'), h('span', { class: 'muted small' }, 'Free. People who connect it still approve it on the consent screen.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const client = await api('/api/v1/oauth-clients', { method: 'POST', body: { name: field(form, 'name'), preset: select.value, redirect_uris: splitList(redirects.value), token_endpoint_auth_method: field(form, 'method'), ...(resource.value ? { resource: resource.value } : {}) } });
        await render();
        replace($('#new-oauth-client'), notice('warn', h('p', {}, h('strong', {}, 'Copy the client secret now. '), 'It is shown once and DBA keeps no copy; to replace it, register the client again.'),
          dl([['Issuer URL (OIDC)', h('code', {}, client.endpoints.issuer)], ['Client ID', h('span', { class: 'mono small wrap' }, client.client_id)], ['Client secret', h('div', { class: 'secret', id: 'oauth-client-secret' }, client.client_secret)],
            ['Authorization URL', h('code', {}, client.endpoints.authorization_endpoint)], ['Token and refresh URL', h('code', {}, client.endpoints.token_endpoint)],
            ['Resource (MCP)', client.resource ? [h('code', {}, client.resource), ' (the client\'s own; the product need not send it)'] : [h('code', {}, client.endpoints.resources.gateway), ' for every site, or one site\'s own ', h('code', {}, '/mcp'), ' URL (omit for OIDC sign-in)']], ['PKCE', 'Required (S256) for MCP; optional for confidential OIDC sign-in']]),
          h('div', { class: 'actions' }, copyButton('Copy client ID', () => client.client_id), copyButton('Copy client secret', () => client.client_secret))));
      } catch (error) { replace(created, errorBox(error)); }
    });
  });
  const rows = data.items.map(c => [
    h('strong', {}, c.name), presets.get(c.preset)?.name ?? c.preset, h('span', { class: 'mono small' }, c.redirect_uris.join(' '), c.resource ? [h('br'), `for ${c.resource}`] : null), date(c.created_at),
    c.connection ? h('a', { href: `#credential/${enc(c.connection.cid)}` }, badge('active', `connected: ${c.connection.sites.join(', ')}`)) : h('span', { class: 'muted small' }, 'not connected by you'),
    h('div', { class: 'actions' }, copyButton('Copy ID', () => c.client_id, { class: 'secondary small' }),
      confirmButton('Forget', `Forget “${c.name}”? It stays usable by anyone who connected it; revoke those connections under Credentials.`, async () => {
        await api(`/api/v1/oauth-clients/${enc(c.id)}`, { method: 'DELETE' });
        flash('success', `Forgot ${c.name}.`); await render();
      }))
  ]);
  return [
    h('h2', { id: 'oauth-clients' }, 'Registered clients'),
    h('p', { class: 'muted' }, 'For products that ask you for an OAuth client ID and secret instead of registering themselves: Teams Developer Portal, Copilot Studio (manual), Power Platform connectors, Gemini Enterprise, Looker Studio connectors, and Firebase Identity Platform (OIDC sign-in). Clients that register themselves (Claude, ChatGPT, Codex, Gemini CLI) need nothing here.'),
    created,
    rows.length ? table(['Name', 'Product', 'Redirects', 'Registered', 'Your connection', ''], rows) : h('p', { class: 'muted' }, 'No registered clients yet.'),
    h('h3', {}, 'Register a client'), form
  ];
}

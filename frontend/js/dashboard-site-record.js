/** What a site's public record says it is: its description, actions and sign-in addresses, on the Audiences page. */
import { api } from './api.js';
import { h, usd, field, notice, splitList } from './html.js';
import { state, enc, flash, errorBox, busy, refreshStrip, render, reveal } from './dashboard.js';
import { labeled, withHelp } from './help.js';

/** The fields of a record, empty for a new site. */
export function recordFields({ description = '', catalog = [], redirect_uris = [] } = {}) {
  return [
    labeled('Description', h('input', { name: 'description', maxlength: 300, value: description, placeholder: 'What your site does, shown on approval pages' }),
      'Optional, up to 300 characters. People see it when they approve a device for your site, and anyone can read it in the list below.'),
    labeled('Action catalog', h('textarea', { name: 'catalog', rows: Math.min(16, Math.max(5, catalog.length + 1)), required: true, spellcheck: 'false', placeholder: 'example:session Sign in to example.com\nexample:notes:read Read notes\nexample:notes:write Write notes' },
      catalog.map(entry => `${entry.action} ${entry.description ?? ''}`.trim()).join('\n')),
    'One per line: the action (namespace, a colon, then a verb), a space, then what it allows in plain words. Up to 200. Grants name these actions, and people read your words when approving.'),
    labeled('OpenID Connect redirect URIs', h('textarea', { name: 'redirect_uris', rows: 2, spellcheck: 'false', placeholder: 'https://example.com/auth/dba/callback' }, redirect_uris.join('\n')),
      'Optional, one per line, up to 10: where people are sent back after signing in to your site with devicebasedauth.org. https, or http on a loopback address such as localhost. Leave empty if your site does not use sign-in.')
  ];
}

/** What the fields of `form` say. An action that `known` (the catalog so far) has keeps the gates it asks for. */
export function readRecord(form, known = []) {
  const gates = new Map(known.map(entry => [entry.action, entry.gates]));
  const catalog = field(form, 'catalog').split('\n').map(line => line.trim()).filter(Boolean).map(line => {
    const [action, ...rest] = line.split(/\s+/);
    return { action, description: rest.join(' '), ...(gates.get(action) ? { gates: gates.get(action) } : {}) };
  });
  return { description: field(form, 'description'), catalog, redirect_uris: splitList(field(form, 'redirect_uris')) };
}

/** Change what an owned site's record says; only what differs is sent. */
export function siteRecord(audience) {
  const out = h('div', {});
  const form = h('form', { class: 'stack site-record-form' }, recordFields(audience),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, `Save for ${usd(state.config.prices.audience)}`),
      `Changes the public record of ${audience.name} at once. Devices can no longer be given an action you take out or rename, and people can no longer be sent back to an address you take out. The gates an action asks for stay as they are. If your site publishes a setup file, change that too, or its next update puts the old values back. Charges ${usd(state.config.prices.audience)}.`)), out);
  const before = readRecord(form, audience.catalog);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const changes = Object.fromEntries(Object.entries(readRecord(form, audience.catalog)).filter(([name, value]) => JSON.stringify(value) !== JSON.stringify(before[name])));
      if (!Object.keys(changes).length) { reveal(out, notice('info', 'Nothing has changed, so nothing was saved or charged.')); return; }
      try {
        await api(`/api/v1/audiences/${enc(audience.name)}`, { method: 'PATCH', body: changes });
        await refreshStrip(); await render(); flash('success', `Saved the details of ${audience.name}.`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return h('details', { class: 'site-record' }, h('summary', {}, 'Description, actions and redirect URIs'), form);
}

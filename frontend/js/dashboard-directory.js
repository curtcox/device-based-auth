/**
 * A link card's group sync panel (STATUS B17 VX7 G6): on a Google workspace link or an Azure
 * graph link, the owner names groups whose members DBA reads daily into the organization's roster,
 * which group gates and require.google / require.entra read. The state loads when the panel opens,
 * so the links page costs one request however many links there are. Group names come from the
 * vendor and are rendered as text only.
 */
import { api } from './api.js';
import { h, replace, money, date, notice, dl } from './html.js';
import { state, enc, flash, errorBox, confirmButton, busy } from './dashboard.js';
import { directoryFormFor, directoryBody, syncRows } from './directory-form.js';

const path = (spec, link) => `/api/v1/${spec.path}/directory/${enc(link.id)}`;

function syncForm(spec, link, sync, show) {
  const result = h('div', { role: 'status' });
  const groups = (sync?.groups || []).map(g => g.email || g.id).join('\n');
  const form = h('form', { class: 'stack' },
    spec.admin ? h('label', {}, 'Admin email (Groups Reader)', h('input', { name: 'admin', type: 'email', required: true, maxlength: 254, autocomplete: 'off', value: sync?.admin || '' })) : null,
    h('label', {}, spec.groupsLabel, h('textarea', { name: 'groups', rows: 3, required: true, autocomplete: 'off' }, groups)),
    h('div', { class: 'actions' },
      h('button', { type: 'submit', class: 'secondary small' }, `${sync?.status === 'live' ? 'Change groups' : 'Start sync'} for ${money(state.config.prices.trust_change)}`),
      sync && sync.status !== 'off' ? confirmButton('Stop', 'Stop this sync? Memberships it wrote lapse within 3 days.', async () => {
        await api(path(spec, link), { method: 'DELETE' });
        flash('success', `Stopped the ${spec.title.toLowerCase()} on ${link.name}.`);
        await show();
      }) : null),
    result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api(path(spec, link), { method: 'PUT', body: directoryBody(spec, { groups: form.elements.groups.value, admin: form.elements.admin?.value }) });
        flash('success', `The ${spec.title.toLowerCase()} on ${link.name} is on; the first read runs within minutes.`);
        await show();
      } catch (error) { replace(result, errorBox(error)); }
    });
  });
  return form;
}

/** The panel for a link, or null when its kinds cannot carry a sync. */
export function directoryPanel(link) {
  const spec = directoryFormFor(link);
  if (!spec) return null;
  const body = h('div', { class: 'stack' }, h('p', { class: 'muted small' }, 'Loading…'));
  const prices = state.config.prices;
  const show = async () => {
    try {
      const sync = await api(path(spec, link));
      replace(body,
        h('p', { class: 'small' }, spec.help),
        h('p', { class: 'muted small' }, `Each daily read costs ${money(prices.directory_sync)} plus ${money(prices.directory_fact)} for each membership it writes. Memberships last 3 days, so a stopped sync lapses rather than revoking at once.`),
        sync.status === 'stopped' ? notice('warn', `This sync stopped (${sync.stopped_reason}). Fix the cause and save the groups again to restart it.`) : null,
        dl(syncRows(spec, sync, date)),
        ['live', 'at_limit'].includes(link.status) ? syncForm(spec, link, sync, show) : notice('warn', 'Verify this link before starting a sync.'));
    } catch (error) {
      replace(body, error.code === 'provider_not_available' ? notice('warn', `${spec.title} is not open yet.`) : errorBox(error));
    }
  };
  const panel = h('details', { class: 'directory-sync' }, h('summary', {}, spec.title), body);
  panel.addEventListener('toggle', () => { if (panel.open) show(); });
  return panel;
}

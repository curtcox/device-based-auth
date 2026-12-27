/**
 * A link card's group sync panel (task B17 VX7 G6): on a Google workspace link or an Azure
 * graph link, the owner names groups whose members DBA reads daily into the organization's roster,
 * which group gates and require.google / require.entra read. The state loads when the panel opens,
 * so the links page costs one request however many links there are. Group names come from the
 * vendor and are rendered as text only.
 */
import { api } from './api.js';
import { h, replace, money, date, notice, dl } from './html.js';
import { state, enc, flash, errorBox, confirmButton, busy, reveal } from './dashboard.js';
import { directoryFormFor, directoryBody, syncRows } from './directory-form.js';
import { labeled, withHelp } from './help.js';

const path = (spec, link) => `/api/v1/${spec.path}/directory/${enc(link.id)}`;

function syncForm(spec, link, sync, show) {
  const result = h('div', { role: 'status' });
  const groups = (sync?.groups || []).map(g => g.email || g.id).join('\n');
  const form = h('form', { class: 'stack' },
    spec.admin ? labeled('Admin email (Groups Reader)', h('input', { name: 'admin', type: 'email', required: true, maxlength: 254, autocomplete: 'off', value: sync?.admin || '' }),
      'The email of a Workspace admin who has the Groups Reader role. devicebasedauth.org reads the groups as this person.') : null,
    labeled(spec.groupsLabel, h('textarea', { name: 'groups', rows: 3, required: true, autocomplete: 'off' }, groups),
      'The groups whose members devicebasedauth.org copies into your organization’s roster each day. Grants and group gates that require membership of a group check this roster.'),
    h('div', { class: 'actions' },
      withHelp(h('button', { type: 'submit', class: 'secondary small' }, `${sync?.status === 'live' ? 'Change groups' : 'Start sync'} for ${money(state.config.prices.trust_change)}`),
        `Charges ${money(state.config.prices.trust_change)} and reads these groups every day from now on, the first time within minutes. Each read is charged as shown above.`),
      sync && sync.status !== 'off' ? confirmButton('Stop', 'Stop this sync? Memberships it wrote lapse within 3 days.', async () => {
        await api(path(spec, link), { method: 'DELETE' });
        flash('success', `Stopped the ${spec.title.toLowerCase()} on ${link.name}.`);
        await show();
      }, { help: 'Stops the daily reads. Memberships already read lapse within 3 days; after that, grants and group gates that rely on them stop passing.' }) : null),
    result);
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        await api(path(spec, link), { method: 'PUT', body: directoryBody(spec, { groups: form.elements.groups.value, admin: form.elements.admin?.value }) });
        flash('success', `The ${spec.title.toLowerCase()} on ${link.name} is on; the first read runs within minutes.`);
        await show();
      } catch (error) { reveal(result, errorBox(error)); }
    });
  });
  return form;
}

/** The panel for a link, or null when its kinds cannot carry a sync or this server runs none for its provider. */
export function directoryPanel(link) {
  const spec = directoryFormFor(link);
  if (!spec || !state.config.directory_syncs.includes(link.provider)) return null;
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
      replace(body, errorBox(error));
    }
  };
  const panel = h('details', { class: 'directory-sync' }, h('summary', {}, spec.title), body);
  panel.addEventListener('toggle', () => { if (panel.open) show(); });
  return panel;
}

/**
 * Roles page (spec/roles.md): who can do what with credentials from this account, by action, and
 * the account's roles: named sets of devices that hold at most a set number of them.
 */
import { api } from './api.js';
import { h, mono, date, copyButton, table, field, splitList, money } from './html.js';
import { enc, flash, confirmButton, onSubmit, render, state, goTo } from './dashboard.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { LIST_LIFE_DAYS } from './dashboard-networks.js';

const change = () => money(state.config.prices.address_list);
const deviceCell = d => [d.name || 'Unnamed device', h('br'), mono(d.device ?? 'no device key')];
const KEY_ID_HELP = 'A device key id (dk_…). The list of who can do what shows those of your devices; on any other device, dba whoami shows its own.';

function whoCan(items) {
  if (!items.length) return h('p', { class: 'muted', id: 'who-can' }, 'No live credential from this account grants anything yet.');
  return table(['Action', 'Device', 'Site', 'On', 'Limited by', 'Expires'], items.flatMap(({ action, devices }) => devices.map(d => [
    h('code', {}, action), deviceCell(d), d.aud.join(', '), d.resources.join() === '*' ? 'Anything' : d.resources.join(', '),
    d.conditions.length ? d.conditions.join(', ') : 'Nothing', h('a', { href: `#credential/${enc(d.cid)}` }, date(d.expires_at * 1000))
  ])), { id: 'who-can' });
}

/** Change a role's name and how many devices may hold it. */
function settingsForm(role) {
  const result = h('div', { id: 'role-settings-result' });
  const form = h('form', { class: 'stack', id: 'role-settings-form' },
    labeled('Name', h('input', { name: 'name', value: role.name, maxlength: 100, required: true }), 'Your name for the role. Grants name it by id, so renaming changes nothing for them.'),
    labeled('Most devices', h('input', { name: 'max_members', type: 'number', min: 1, max: 1000, value: role.max_members, required: true }), 'How many devices may hold the role at once, 1 to 1000. It cannot be fewer than hold it now: remove some first.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save role'), `Keeps the devices that hold the role. Costs about ${change()}. Needs a recent sign-in.`)));
  return onSubmit(form, result, async () => {
    const url = `/api/v1/roles/${enc(role.id)}`;
    // The change replaces the whole role, so it sends the members as they are now, not as this page was drawn.
    const { members } = await api(url);
    const most = Number(field(form, 'max_members'));
    const saved = await api(url, { method: 'PUT', body: { name: field(form, 'name'), max_members: most, members } });
    await render();
    flash('success', `Saved “${saved.name}”: up to ${most} device${most === 1 ? '' : 's'}.`);
  });
}

async function roleView(id) {
  const [role, { roles }] = await Promise.all([api(`/api/v1/roles/${enc(id)}`), api('/api/v1/authorizations')]);
  const names = new Map(roles.find(r => r.id === role.id)?.members.map(m => [m.device, m.name]));
  const full = role.members.length >= role.max_members;
  const form = h('form', { class: 'stack', id: 'role-add-form' },
    labeled('Device', h('input', { name: 'device', placeholder: 'dk_…', required: true, spellcheck: 'false' }), `${KEY_ID_HELP} It may belong to anyone.`),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Add device'), [h('strong', {}, 'Lets the device act in this role everywhere the role is named. '),
      `${full ? `The role is full (${role.members.length} of ${role.max_members}), so this is refused until you remove a device. ` : ''}Verifiers see it within a minute or so. Costs about ${change()}. Needs a recent sign-in.`])));
  const result = h('div', { id: 'role-result' });
  return [
    h('p', {}, h('a', { href: '#roles' }, '← Roles')),
    h('h1', { id: 'role' }, role.name),
    pageIntro({
      what: 'One role: the devices that hold it, and how many may.',
      why: 'Come here to hand a job from one device to another: remove the old one, then add the new one. Credentials naming the role follow without being reissued.',
      more: h('p', {}, 'A role is published signed, so anyone holding its address can read its device key ids. Read more in ', h('a', { href: '/docs/device-to-device.html#roles' }, 'Devices that trust each other'), '.')
    }),
    h('p', { class: 'muted small', id: 'role-summary' }, mono(`role:${role.id}`), ` · ${role.members.length} of ${role.max_members} · version ${role.ver} · changed ${date(role.updated_at)} · named by ${role.used_by.length} live credential${role.used_by.length === 1 ? '' : 's'}`),
    h('div', { class: 'actions' }, withHelp(copyButton('Copy role name', () => `role:${role.id}`, { id: 'copy-role' }), 'Copies the name to use in a grant\'s resources or as the receiver of a device message.')),
    role.members.length ? table(['Device', ''], role.members.map(dk => [deviceCell({ device: dk, name: names.get(dk) }),
      confirmButton('Remove', `Remove ${names.get(dk) || dk} from “${role.name}”?`, async () => {
        await api(`/api/v1/roles/${enc(role.id)}/members/${enc(dk)}`, { method: 'DELETE' });
        await render();
        flash('success', `${names.get(dk) || 'The device'} no longer holds “${role.name}”.`);
      }, { help: `The device stops acting in this role within a minute or so. Its own credentials stay. Costs about ${change()}. You can add it again.` })]), { id: 'role-members' })
      : h('p', { class: 'muted', id: 'role-members' }, 'No device holds this role.'),
    h('h2', {}, 'Add a device'),
    onSubmit(form, result, async () => {
      const device = field(form, 'device').trim();
      await api(`/api/v1/roles/${enc(role.id)}/members/${enc(device)}`, { method: 'PUT' });
      await render();
      flash('success', `${device} now holds “${role.name}”.`);
    }),
    h('h2', {}, 'Name and size'),
    ...settingsForm(role),
    h('h2', {}, 'Delete'),
    confirmButton('Delete role', `Delete “${role.name}”?`, async () => {
      await api(`/api/v1/roles/${enc(role.id)}`, { method: 'DELETE' });
      goTo('#roles', `Deleted ${role.name}.`);
    }, { help: [h('strong', {}, 'Cannot be undone. '), `Every grant naming the role stops matching its devices within a minute or so${role.used_by.length ? ` (${role.used_by.length} live credential(s) name it)` : ''}. Needs a recent sign-in.`] })
  ];
}

/** The page: who can do what and every role, or one role (#roles/role_…). */
export async function rolesView(id) {
  if (id) return roleView(id);
  const { items, roles } = await api('/api/v1/authorizations');
  const result = h('div', { id: 'role-create-result' });
  const form = h('form', { class: 'stack', id: 'role-create-form' },
    labeled('Name', h('input', { name: 'name', placeholder: 'Portal monitors', maxlength: 100, required: true }), 'Your name for the role, such as the job its devices do. Grants name it by id, so renaming changes nothing for them.'),
    labeled('Most devices', h('input', { name: 'max_members', type: 'number', min: 1, max: 1000, value: 1, required: true }), 'How many devices may hold the role at once, 1 to 1000. 1 makes it exclusive: another is refused until you remove the first.'),
    labeled('Devices', h('textarea', { name: 'members', rows: 2, spellcheck: 'false', placeholder: 'dk_…' }), `Optional, one per line or comma-separated. ${KEY_ID_HELP}`),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Create role'), `Creates and publishes the role, which then opens. Costs about ${money(state.config.prices.address_list + LIST_LIFE_DAYS * state.config.prices.address_list_day)}, which includes 13 months of publishing.`)));
  return [
    h('h1', { id: 'roles' }, 'Roles'),
    pageIntro({
      what: 'See which devices can do what with your credentials, and manage roles: named sets of devices.',
      why: 'Name a role in a grant or a message when the job matters and the device doing it may change, such as the one server that lets people in.',
      more: h('p', {}, 'Read more in ', h('a', { href: '/docs/device-to-device.html#roles' }, 'Devices that trust each other'), '.')
    }),
    h('h2', {}, 'Who can do what'), whoCan(items),
    h('h2', {}, 'Your roles'),
    roles.length ? table(['Role', 'Devices', 'Holds', ''], roles.map(r => [h('a', { href: `#roles/${enc(r.id)}` }, r.name), r.members.length ? r.members.map(m => h('div', {}, m.name || mono(m.device))) : 'None', `${r.members.length} of ${r.max_members}`, mono(r.id)]), { id: 'role-list' })
      : h('p', { class: 'muted', id: 'role-list' }, 'No roles yet.'),
    h('h2', {}, 'Create a role'),
    onSubmit(form, result, async () => {
      const made = await api('/api/v1/roles', { method: 'POST', body: { name: field(form, 'name'), max_members: Number(field(form, 'max_members')), members: splitList(field(form, 'members')) } });
      goTo(`#roles/${made.id}`, `Created ${made.name} for ${money(made.cost_microdollars)}.`);
    })
  ];
}

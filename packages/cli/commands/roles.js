/** `dba roles` and `dba who-can` (spec/roles.md): named sets of devices, and who can do what. */
import { UsageError, ApiError } from '../errors.js';
import { secondsOption } from '../args.js';
import { out, accountAuth } from './profile.js';
import { requestChange, reportChange } from './changes.js';

const USAGE = 'dba roles list | show ROLE | create --name NAME [--max N] [--devices dk_…,dk_…] | add ROLE DEVICE [--wait SECONDS] | remove ROLE DEVICE | delete ROLE';
const DEVICE = /^dk_[A-Za-z0-9_-]{43}$/;
const pathOf = (...parts) => ['/api/v1/roles', ...parts.map(encodeURIComponent)].join('/');
/** A role's id, as given or in the role:<id> form grants and messages use. */
const roleId = text => String(text ?? '').replace(/^role:/, '');
/** A device key id, as given or in the device:<id> form. */
function deviceId(text) {
  const dk = String(text ?? '').replace(/^device:/, '');
  if (!DEVICE.test(dk)) throw new UsageError(`"${text ?? ''}" is not a device key id (dk_…); \`dba who-can\` and \`dba whoami\` show them`);
  return dk;
}

/** Readable lines for who can do what. */
export function describeAuthorizations({ items, roles }) {
  const who = d => `${d.name || 'Unnamed device'} (${d.device ?? 'no device key'})`;
  return [
    ...items.flatMap(({ action, devices }) => [action, ...devices.map(d => `  ${who(d)} at ${d.aud.join(', ')}${d.resources.join() === '*' ? '' : ` on ${d.resources.join(', ')}`}${d.conditions.length ? `, limited by ${d.conditions.join(', ')}` : ''}`)]),
    ...roles.flatMap(r => [`role:${r.id} "${r.name}", ${r.members.length} of ${r.max_members}`, ...r.members.map(m => `  ${who(m)}`)])
  ];
}

export async function whoCanCommand(profile, { options, positionals: [action] }) {
  const query = new URLSearchParams({ ...(action ? { action } : {}), ...(options.device ? { device: deviceId(options.device) } : {}) }).toString();
  const answer = await profile.client.request('GET', `/api/v1/authorizations${query ? `?${query}` : ''}`, await accountAuth(profile, 'credentials:read'));
  if (options.json) { out(JSON.stringify({ items: answer.items, roles: answer.roles }, null, 2)); return 0; }
  const lines = describeAuthorizations(answer);
  for (const line of lines.length ? lines : ['No device can do that with a credential from this account.']) out(line);
  return 0;
}

export async function rolesCommand(profile, { options, positionals }) {
  const [sub = 'list', id, member] = positionals; const role = roleId(id);
  const print = (value, text) => { out(options.json ? JSON.stringify(value, null, 2) : text); return 0; };
  if (sub === 'list') {
    const { items } = await profile.client.request('GET', pathOf(), await accountAuth(profile, 'roles:read'));
    return print({ items }, items.length ? items.map(r => `role:${r.id}  v${r.ver}  ${r.name}`).join('\n') : 'No roles. Make one: dba roles create --name "Portal monitors"');
  }
  if (sub === 'create') {
    if (!options.name) throw new UsageError('dba roles create needs --name');
    if (options.max !== undefined && !/^\d{1,4}$/.test(options.max)) throw new UsageError('--max takes a whole number from 1 to 1000');
    const members = (options.devices ?? '').split(',').map(s => s.trim()).filter(Boolean).map(deviceId);
    const made = await profile.client.request('POST', pathOf(), { ...await accountAuth(profile, 'roles:write'), body: { name: options.name, max_members: Number(options.max ?? Math.max(1, members.length)), members } });
    return print(made, `Created role:${made.id} "${made.name}" for ${made.cost_microdollars} µ$ (${made.uri}).`);
  }
  if (!['show', 'add', 'remove', 'delete'].includes(sub)) throw new UsageError(`Unknown roles command "${sub}". Usage: ${USAGE}`);
  if (!role) throw new UsageError(`Usage: ${USAGE}`);
  if (sub === 'show') {
    const r = await profile.client.request('GET', pathOf(role), await accountAuth(profile, 'roles:read'));
    return print(r, [`role:${r.id} "${r.name}" v${r.ver}: ${r.members.length} of ${r.max_members} device${r.max_members === 1 ? '' : 's'}, named by ${r.used_by.length} live credential${r.used_by.length === 1 ? '' : 's'}`, ...r.members.map(dk => `  ${dk}`)].join('\n'));
  }
  const auth = await accountAuth(profile, 'roles:write');
  if (sub === 'delete') {
    await profile.client.request('DELETE', pathOf(role), auth);
    return print({ id: role, deleted: true }, `Deleted ${role}. Nothing matches through it any more.`);
  }
  const device = deviceId(member);
  if (sub === 'remove') {
    const r = await profile.client.request('DELETE', pathOf(role, 'members', device), auth);
    return print(r, `${device} no longer holds role:${role}; verifiers see it within a minute or so.`);
  }
  try {
    const r = await profile.client.request('PUT', pathOf(role, 'members', device), auth);
    return print(r, `${device} now holds role:${role}; verifiers see it within a minute or so.`);
  } catch (error) {
    // Adding a device is the owner's decision: ask for exactly this one.
    if (!(error instanceof ApiError) || error.code !== 'reverification_required' || !error.body?.change_request) throw error;
    return reportChange(await requestChange(profile, auth, { kind: 'role_member_add', params: { role, device }, waitSeconds: secondsOption(options.wait, 'wait') }), options);
  }
}

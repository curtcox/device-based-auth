/** `dba address-lists`: the account's named address lists (task B10 N3, N9). */
import { UsageError } from '../errors.js';
import { out, readTextFile, usableDevice } from './profile.js';

const USAGE = 'dba address-lists list | show ID | create --name NAME (--cidrs A,B | --file F) | set ID [--name NAME] (--cidrs A,B | --file F) | delete ID';

/** API key from DBA_API_KEY, else this device's credential. */
async function accountAuth(profile, scope) {
  const apiKey = process.env.DBA_API_KEY?.trim();
  if (apiKey) return { apiKey };
  try { return { device: await usableDevice(profile) }; } catch (error) {
    if (error instanceof UsageError) throw new UsageError(`${error.message} Or set DBA_API_KEY to an API key with ${scope}.`);
    throw error;
  }
}

/**
 * Ranges from --cidrs (comma-separated) or --file (one per line; blank lines and # comments
 * skipped). The server checks and normalizes them.
 */
export function cidrsFrom({ cidrs, file: text }) {
  if (cidrs !== undefined && text !== undefined) throw new UsageError('Give --cidrs or --file, not both');
  const items = cidrs !== undefined ? cidrs.split(',') : text !== undefined ? text.split('\n').map(line => line.replace(/#.*/, '')) : null;
  return items && items.map(s => s.trim()).filter(Boolean);
}

/** One line per list: id, count, version, name. */
export function formatAddressLists(items) {
  if (!items.length) return ['No address lists. Make one: dba address-lists create --name Office --cidrs 203.0.113.0/24'];
  return items.map(l => `${l.id}  ${String(l.count).padStart(6)} range${l.count === 1 ? ' ' : 's'}  v${l.ver}  ${l.name}`);
}

export async function addressListsCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  const path = id ? `/api/v1/address-lists/${encodeURIComponent(id)}` : '/api/v1/address-lists';
  const json = value => out(JSON.stringify(value, null, 2));
  const ranges = async () => cidrsFrom({ cidrs: options.cidrs, file: options.file === undefined ? undefined : await readTextFile(options.file) ?? (() => { throw new UsageError(`Cannot read ${options.file}`); })() });
  if ((sub === 'show' || sub === 'set' || sub === 'delete') && !id) throw new UsageError(`Usage: ${USAGE}`);
  if (sub === 'list') {
    const { items } = await profile.client.request('GET', path, await accountAuth(profile, 'networks:read'));
    if (options.json) return json({ items });
    for (const line of formatAddressLists(items)) out(line);
    return;
  }
  if (sub === 'show') {
    const list = await profile.client.request('GET', path, await accountAuth(profile, 'networks:read'));
    if (options.json) return json(list);
    out(`${list.id} "${list.name}" v${list.ver}, ${list.count} range${list.count === 1 ? '' : 's'}`);
    out(`Name it in grants: "net": { "client": { "addresses": { "lists": [{ "id": "${list.id}", "uri": "${list.uri}" }] } } }`);
    for (const c of list.cidrs) out(c);
    return;
  }
  if (sub === 'create' || sub === 'set') {
    const cidrs = await ranges();
    if (!cidrs) throw new UsageError(`Usage: ${USAGE}`);
    if (sub === 'create' && !options.name) throw new UsageError('dba address-lists create needs --name');
    const body = { ...(options.name !== undefined ? { name: options.name } : {}), cidrs };
    const saved = await profile.client.request(sub === 'create' ? 'POST' : 'PUT', path, { ...await accountAuth(profile, 'networks:write'), body });
    if (options.json) return json(saved);
    out(`${sub === 'create' ? 'Created' : 'Replaced'} ${saved.id} "${saved.name}" v${saved.ver} with ${saved.count} range${saved.count === 1 ? '' : 's'}; verifiers see it within a minute or so (${saved.uri}).`);
    return;
  }
  if (sub === 'delete') {
    await profile.client.request('DELETE', path, await accountAuth(profile, 'networks:write'));
    out(`Deleted ${id}. Grants that name it now match no address through it.`);
    return;
  }
  throw new UsageError(`Unknown address-lists command "${sub}". Usage: ${USAGE}`);
}

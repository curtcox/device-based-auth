/** `dba address-lists`: the account's named address lists (task B10 N3, N9). */
import { UsageError } from '../errors.js';
import { listsCommand } from './lists.js';

const USAGE = 'dba address-lists list | show ID | create --name NAME (--cidrs A,B | --file F) | set ID [--name NAME] (--cidrs A,B | --file F) [--wait SECONDS] | delete ID [--wait SECONDS]';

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

const ranges = count => `${count} range${count === 1 ? '' : 's'}`;

export const addressListsCommand = listsCommand({
  command: 'address-lists', usage: USAGE, format: formatAddressLists,
  bodyFrom: ({ cidrs }, file) => { const items = cidrsFrom({ cidrs, file }); return items && { cidrs: items }; },
  describe: list => [
    `${list.id} "${list.name}" v${list.ver}, ${ranges(list.count)}`,
    `Name it in grants: "net": { "client": { "addresses": { "lists": [{ "id": "${list.id}", "uri": "${list.uri}" }] } } }`,
    ...list.cidrs
  ],
  saved: list => `with ${ranges(list.count)}`,
  deleted: 'Grants that name it now match no address through it.'
});

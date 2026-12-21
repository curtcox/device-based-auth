import { ApiError } from '../utils/errors.js';
import { object, read, string, write } from './tool-schema.js';

/**
 * MCP tools for the account's named area, hours and address lists (^list-change-requests). Making
 * one widens nothing (no grant names it yet); changing one asks the owner, unless it only removes
 * entries; deleting one asks the owner.
 */
const kind = { type: 'string', enum: ['area', 'hours', 'address'] };
const array = { type: 'array', items: { type: 'object' } };
const entries = { areas: array, tz: string, windows: array, cidrs: { type: 'array', items: string } };
const ENTRIES = 'area: areas, [{ lat, lon, radius_m }] or [{ polygon: [{ lat, lon }, …] }]; hours: tz (an IANA zone) and windows [{ days?, from, to }]; address: cidrs';
const wait_seconds = { type: 'integer' };
const fields = args => Object.fromEntries(['name', ...Object.keys(entries)].filter(key => args[key] !== undefined).map(key => [key, args[key]]));

export const LIST_TOOLS = [
  { name: 'list_named_lists', title: 'List named lists', annotations: read, thirdParty: ['items[].name'], scope: 'networks:read', description: 'The account\'s named lists of one kind (area, hours or address): ids, names, versions and URIs. Grants name them, so changing a list changes every credential that does.', inputSchema: object({ kind }, ['kind']), path: '/api/v1/:kind-lists' },
  { name: 'get_named_list', title: 'Get named list', annotations: read, thirdParty: ['name'], scope: 'networks:read', description: 'One named list with its entries and used_by, the live credentials naming it. Read it before change_named_list, which replaces every entry.', inputSchema: object({ kind, id: string }, ['kind', 'id']), path: '/api/v1/:kind-lists/:id' },
  { name: 'create_named_list', title: 'Create a named list', annotations: write(false, false), thirdParty: ['name'], scope: 'networks:write', invoking: 'Creating the list…', invoked: 'List created', description: `Create a named list. ${ENTRIES}. No grant names it yet, so it allows nothing by itself. Charges address_list by size and 13 months of address_list_day.`, inputSchema: object({ kind, name: string, ...entries }, ['kind', 'name']), path: '/api/v1/:kind-lists', method: 'POST', body: fields },
  { name: 'change_named_list', title: 'Change a named list', annotations: write(true, false), thirdParty: ['summary', 'name'], scope: 'networks:write', local: 'list-change', invoking: 'Changing the list…', invoked: 'List change sent', description: `Replace a named list's entries (send all of them) and its name, if given. ${ENTRIES}. An area or hours change that only removes entries is made at once: outcome changed. Any other asks the account owner: outcome asked, with the summary of what is added and removed; show it with approve_url, then poll get_change_request. Nothing changes until they approve, and change_outdated means the list changed meanwhile. Up to about 10 KiB. Charged change_request when it asks, and address_list when it changes.`, inputSchema: object({ kind, id: string, name: string, ...entries, wait_seconds }, ['kind', 'id']) },
  { name: 'delete_named_list', title: 'Delete a named list', annotations: write(true, false), thirdParty: ['summary'], scope: 'networks:write', invoking: 'Asking the owner…', invoked: 'Deletion requested', description: 'Ask the account owner to approve deleting a named list, by its id. The summary says which credentials name it: they are refused wherever only this list let them in. Nothing changes until the owner approves: show approve_url, then poll get_change_request. Charged change_request.', inputSchema: object({ id: string, wait_seconds }, ['id']), path: '/api/v1/change-requests', method: 'POST', body: ({ id, wait_seconds: wait }) => ({ kind: 'list_delete', params: { list: id }, wait_seconds: wait }) }
];

/**
 * change_named_list. It asks first, so a caller that could widen a list directly (an API key) still
 * asks here; the refusal that says no approval is needed is the only way to the direct change.
 */
export async function changeList(args, invoke) {
  const send = async (path, method, body) => {
    const response = await invoke(path, method, body);
    return { ok: response.ok, status: response.status, data: await response.json() };
  };
  const body = fields(args);
  let outcome = 'asked';
  let sent = await send('/api/v1/change-requests', 'POST', { kind: 'list_replace', params: { list: args.id, ...body }, wait_seconds: args.wait_seconds });
  if (sent.data.code === 'change_request_not_needed') {
    outcome = 'changed';
    sent = await send(`/api/v1/${encodeURIComponent(args.kind)}-lists/${encodeURIComponent(args.id)}`, 'PUT', body);
  }
  if (!sent.ok) throw new ApiError(sent.status, sent.data.code, sent.data.error);
  return { outcome, ...sent.data };
}

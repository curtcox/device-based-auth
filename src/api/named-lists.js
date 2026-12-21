import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn, recentlySignedIn } from '../auth/reverify.js';
import { PUBLIC } from '../auth/scopes.js';
import { DEVICE_KEY_ID } from '../../packages/verify/src/device-key.js';
import { NAMED_LIST_KINDS, NAMED_LIST_LIMITS, cleanNamedListInput, namedListKind, namedListKey } from '../services/named-lists.js';

const V1 = '/api/v1';

/** Which kind of list a route is about. */
export const listKindOf = route => route.path.includes('/area-lists') ? 'area' : route.path.includes('/roles') ? 'role' : 'hours';

// Roles (spec/roles.md) are named lists of devices, with scopes of their own.
const ROLE_ROUTES = [
  { method: 'GET', path: `${V1}/roles`, access: 'roles:read', handler: 'named-lists' },
  { method: 'POST', path: `${V1}/roles`, access: 'roles:write', handler: 'named-lists', billable: 'address_list' },
  { method: 'GET', path: `${V1}/roles/:id`, access: 'roles:read', handler: 'named-lists' },
  { method: 'PUT', path: `${V1}/roles/:id`, access: 'roles:write', handler: 'named-lists', billable: 'address_list' },
  { method: 'DELETE', path: `${V1}/roles/:id`, access: 'roles:write', handler: 'named-lists' },
  { method: 'PUT', path: `${V1}/roles/:id/members/:device`, access: 'roles:write', handler: 'named-lists', billable: 'address_list', summary: 'Add a device (its key id, dk_…) to a role. 409 role_full when it holds max_members already: remove one first. Adding a member again changes nothing. Charges the address_list price. A device without a recent sign-in asks with a change request (kind role_member_add).' },
  { method: 'DELETE', path: `${V1}/roles/:id/members/:device`, access: 'roles:write', handler: 'named-lists', billable: 'address_list', summary: 'Remove a device from a role, at once and without approval. Charges the address_list price.' },
  { method: 'GET', path: `${V1}/authorizations`, access: 'credentials:read', handler: 'named-lists', summary: 'Who can do what: for each action, the devices whose live credentials from this account grant it, with their resources and the kinds of condition on the grant; and each role with its members. ?action= and ?device=dk_… narrow it.' }
];

/** Routes for named lists, spliced into API_ROUTES; they reuse the address lists' scopes and prices. */
export const NAMED_LIST_ROUTES = ['area-lists', 'hours-lists'].flatMap((base) => [
  { method: 'GET', path: `${V1}/${base}`, access: 'networks:read', handler: 'named-lists' },
  { method: 'POST', path: `${V1}/${base}`, access: 'networks:write', handler: 'named-lists', billable: 'address_list' },
  { method: 'GET', path: `${V1}/${base}/:id`, access: 'networks:read', resource: 'id', handler: 'named-lists' },
  { method: 'PUT', path: `${V1}/${base}/:id`, access: 'networks:write', resource: 'id', handler: 'named-lists', billable: 'address_list' },
  { method: 'DELETE', path: `${V1}/${base}/:id`, access: 'networks:write', resource: 'id', handler: 'named-lists' },
]).concat(ROLE_ROUTES, ['areas', 'hours', 'roles'].map((dir) => ({ method: 'GET', path: `/status/v1/${dir}/:id`, access: PUBLIC, handler: 'published-named-list' })))
  // A dry run prices a list by its body (dry-run.js).
  .map(route => route.billable ? { ...route, quote: 'named-list' } : route);

/**
 * Named area and hours lists (done/named_area_lists.md): /api/v1/area-lists and
 * /api/v1/hours-lists. GET lists or reads them; POST creates one; PUT replaces its body (and
 * name); DELETE publishes a tombstone. A replace that only removes entries narrows every grant
 * naming the list and needs nothing more; any other replace, and a delete, needs a recent
 * sign-in, as address-list changes do.
 */
export async function namedLists(route, request, env, auth) {
  if (route.path.endsWith('/authorizations')) {
    const query = new URL(request.url).searchParams; const device = query.get('device') || undefined;
    assert(device === undefined || DEVICE_KEY_ID.test(device), 'invalid_request', 'device must be a device key id (dk_…)');
    return rpc(env.ACCOUNTS, auth.account, 'authorizations', { action: query.get('action') || undefined, device });
  }
  const kind = listKindOf(route);
  const k = NAMED_LIST_KINDS[kind];
  const id = route.params.id;
  const notFound = `${k.label[0].toUpperCase()}${k.label.slice(1)} not found`;
  assert(id === undefined || k.id.test(id), 'not_found', notFound, 404);
  const account = auth.account;
  if (route.params.device !== undefined) {
    assert(DEVICE_KEY_ID.test(route.params.device), 'invalid_role', 'A member is a device key id (dk_…); dba whoami shows a device its own');
    const remove = request.method === 'DELETE';
    if (!remove) requireRecentSignIn(auth, 'add a device to a role', 'role_member_add');
    return rpc(env.ACCOUNTS, account, 'role-member', { id, device: route.params.device, remove });
  }
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, account, 'get-named-list', { id, kind }) : rpc(env.ACCOUNTS, account, 'list-named-lists', { kind });
  if (request.method === 'POST') return rpc(env.ACCOUNTS, account, 'create-named-list', { kind, input: cleanNamedListInput(kind, await readJson(request, NAMED_LIST_LIMITS.bodyBytes), { create: true }) });
  if (request.method === 'PUT') {
    const input = cleanNamedListInput(kind, await readJson(request, NAMED_LIST_LIMITS.bodyBytes), { create: false });
    if (recentlySignedIn(auth)) return rpc(env.ACCOUNTS, account, 'replace-named-list', { id, kind, input });
    try {
      return await rpc(env.ACCOUNTS, account, 'replace-named-list', { id, kind, input, narrow_only: true });
    } catch (error) {
      if (error?.code === 'needs_recent_sign_in') requireRecentSignIn(auth, `widen or change a ${k.label}`, kind === 'role' ? null : 'list_replace');
      throw error;
    }
  }
  requireRecentSignIn(auth, `delete a ${k.label}`, kind === 'role' ? null : 'list_delete');
  return rpc(env.ACCOUNTS, account, 'delete-named-list', { id, kind });
}

const HEADERS = { 'Content-Type': 'application/jwt', 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*' };

/** GET /status/v1/areas/:id and /status/v1/hours/:id: a published list through the Worker (local mode; production serves R2 behind the CDN). */
export async function publishedNamedList(route, env) {
  const kind = namedListKind(route.params.id);
  assert(kind && route.path.includes(`/${kind.path}/`), 'not_found', 'Unknown list', 404);
  const object = await env.STATUS_BUCKET.get(namedListKey(route.params.id));
  assert(object, 'not_found', 'Unknown list', 404);
  return new Response(await object.text(), { headers: HEADERS });
}

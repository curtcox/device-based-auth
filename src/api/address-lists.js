import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { ADDRESS_LIST_ID } from '../../packages/verify/src/net.js';
import { cleanAddressListInput, addressListKey } from '../services/address-lists.js';

// 10,000 ranges of up to 43 characters each, quoted and separated.
export const ADDRESS_LIST_BODY_LIMIT = 600 * 1024;

/**
 * Named address lists (task B10 N3, done/network_constraints.md §4). GET lists or reads them;
 * POST creates one; PUT replaces its ranges (and name); DELETE publishes a tombstone. Replacing
 * and deleting need a recent sign-in, as gate changes do: widening a list widens every grant that
 * names it, and deleting one stops them all.
 */
export async function addressLists(route, request, env, auth) {
  const id = route.params.id;
  assert(id === undefined || ADDRESS_LIST_ID.test(id), 'not_found', 'Address list not found', 404);
  if (request.method === 'GET') return id ? rpc(env.ACCOUNTS, auth.account, 'get-address-list', { id }) : rpc(env.ACCOUNTS, auth.account, 'list-address-lists');
  if (request.method === 'POST') {
    const input = cleanAddressListInput(await readJson(request, ADDRESS_LIST_BODY_LIMIT), { create: true });
    // An audience list (plan §4): only the audience's owner, who proved its domain, may publish one.
    let audience = null;
    if (input.audience) {
      const record = await rpc(env.REGISTRY, 'global', 'get', { name: input.audience });
      assert(record.owner === auth.account, 'not_audience_owner', 'Only the account that owns this audience can publish address lists for it', 403);
      audience = { name: record.name, namespace: record.namespace };
    }
    const created = await rpc(env.ACCOUNTS, auth.account, 'create-address-list', { input, audience });
    if (audience) await indexAudienceList(env, auth.account, audience.name, { add: { id: created.id, name: created.name, uri: created.uri } });
    return created;
  }
  if (request.method === 'PUT') {
    requireRecentSignIn(auth, 'change an address list', 'list_replace');
    return replaceAddressList(env, auth.account, id, cleanAddressListInput(await readJson(request, ADDRESS_LIST_BODY_LIMIT), { create: false }));
  }
  requireRecentSignIn(auth, 'delete an address list', 'list_delete');
  return deleteAddressList(env, auth.account, id);
}

/** Replace a list. `approved`: { ver, change } when its owner approved this change to that version. */
export async function replaceAddressList(env, account, id, input, approved) {
  const replaced = await rpc(env.ACCOUNTS, account, 'replace-address-list', { id, input, approved });
  if (replaced.audience) await indexAudienceList(env, account, replaced.audience, { add: { id, name: replaced.name, uri: replaced.uri } });
  return replaced;
}

/** Delete a list; `approved` as above. */
export async function deleteAddressList(env, account, id, approved) {
  const deleted = await rpc(env.ACCOUNTS, account, 'delete-address-list', { id, approved });
  if (deleted.audience) await indexAudienceList(env, account, deleted.audience, { remove: id });
  return deleted;
}

/**
 * Keep the audience's public record (GET /api/v1/audiences/{name}: address_lists) in step. The
 * list works without it (its published copy carries the audience), so a failure is only logged.
 */
async function indexAudienceList(env, owner, name, change) {
  try { await rpc(env.REGISTRY, 'global', 'audience-address-list', { name, owner, ...change }); }
  catch (error) { console.error('audience address list index failed', name, error?.message); }
}

const HEADERS = { 'Content-Type': 'application/jwt', 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*' };

/**
 * GET /status/v1/addresses/:id: a published list through the Worker (production verifiers fetch
 * status.devicebasedauth.org, the same R2 object behind the CDN; local mode uses this route).
 */
export async function publishedAddressList(route, env) {
  assert(ADDRESS_LIST_ID.test(route.params.id), 'not_found', 'Unknown address list', 404);
  const object = await env.STATUS_BUCKET.get(addressListKey(route.params.id));
  assert(object, 'not_found', 'Unknown address list', 404);
  return new Response(await object.text(), { headers: HEADERS });
}

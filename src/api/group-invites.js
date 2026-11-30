import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';

/**
 * Group gate invites on the invited account (STATUS B17 VX7, todo/group_gate.md §4.2): GET lists
 * the waiting invites with the setting and the muted askers; POST …/settings { enabled } turns
 * invites on or off; POST …/:id/mute mutes the account that sent an invite; DELETE
 * …/mutes/:id unmutes. Answering is G4. Signed-in owner only for now (device, CLI and MCP: G5).
 */
export async function groupInvites(route, request, env, auth) {
  const path = new URL(request.url).pathname;
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-group-invites');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'unmute-group-invites', { id: route.params.id });
  if (path.endsWith('/mute')) return rpc(env.ACCOUNTS, auth.account, 'mute-group-invites', { id: route.params.id });
  const body = await readJson(request, 1024);
  assert(typeof body?.enabled === 'boolean', 'invalid_request', 'enabled must be true or false');
  return rpc(env.ACCOUNTS, auth.account, 'set-group-invites', { enabled: body.enabled });
}

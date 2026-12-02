import { SESSION } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { verifyToken } from '../auth/tokens.js';
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { circleGatesAvailable } from '../durable-objects/circle-gates.js';

export const CIRCLE_ROUTES = [
  { method: 'GET', path: '/api/v1/circles/:id', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circles/:id/invitations', access: SESSION, handler: 'circles', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: '/api/v1/circles/:id/invitations/:invitation', access: SESSION, handler: 'circles' },
  { method: 'PUT', path: '/api/v1/circles/:id/members/:member/sharing', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circle-invitations/inspect', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circle-invitations/accept', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circle-memberships', access: SESSION, handler: 'circles' },
  { method: 'PUT', path: '/api/v1/circle-memberships/:owner/:gate/sharing', access: SESSION, handler: 'circles' },
];

/** No token in an API URL: membership links use a fragment and send their token in the body. */
export async function circles(route, request, env, auth) {
  assert(circleGatesAvailable(env), 'not_found', 'Circle gates are not available on this server', 404);
  assert(auth.session === true, 'session_required', 'Circle membership belongs to the signed-in person', 403);
  const path = new URL(request.url).pathname;
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, route.params.id ? 'circle' : 'circle-memberships', { id: route.params.id });
  requireRecentSignIn(auth, 'change your circle');
  if (path.includes('/circle-invitations/')) {
    const { token } = await readJson(request, 4096);
    const link = await verifyToken(token, 'dbac_', env.TOKEN_SIGNING_KEY, 2048);
    assert(link && link.b === auth.account && typeof link.a === 'string' && typeof link.g === 'string' && typeof link.i === 'string', 'invalid_invitation', 'Invitation is invalid, expired, or for another account', 403);
    const args = { id: link.g, invitation: link.i, member: auth.account, token };
    const info = await rpc(env.ACCOUNTS, link.a, 'circle-invitation', args);
    if (path.endsWith('/inspect')) return info;
    await rpc(env.ACCOUNTS, auth.account, 'circle-consent', { owner: link.a, gate: link.g, label: info.circle.label });
    return rpc(env.ACCOUNTS, link.a, 'circle-join', args);
  }
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'circle-cancel-invitation', { id: route.params.id, invitation: route.params.invitation });
  const body = await readJson(request, 1024);
  if (path.endsWith('/sharing')) return route.params.owner
    ? rpc(env.ACCOUNTS, auth.account, 'circle-consent-sharing', { owner: route.params.owner, gate: route.params.gate, enabled: body.enabled })
    : rpc(env.ACCOUNTS, auth.account, 'circle-sharing', { id: route.params.id, member: route.params.member, enabled: body.enabled });
  return rpc(env.ACCOUNTS, auth.account, 'circle-invite', { id: route.params.id, member: body.account, label: body.label, operation: request.headers.get('Idempotency-Key') });
}

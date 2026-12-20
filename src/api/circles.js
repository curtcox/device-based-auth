import { serviceCircleStatus } from './service-circles.js';
import { authorize } from './authorize.js';
import { SESSION, DASHBOARD_UNLOCKED, canAccess } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { verifyToken } from '../auth/tokens.js';
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { circleGatesAvailable } from '../durable-objects/circle-gates.js';
import { evaluateGrants } from '../../packages/verify/src/grants.js';

/** A complete matching device grant governs the cap on aggregate-policy read fees. */
export function circleReadBudget(auth, id) {
  if (!auth.device?.dba || canAccess(auth, SESSION)) return undefined;
  const grants = auth.device.payload.grants;
  const result = evaluateGrants(grants, { action: 'dba:circles:read', resource: id, now: Math.floor(Date.now() / 1000),
    location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation });
  const usable = result.results.flatMap((r, i) => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy ? [grants[i]] : []);
  assert(usable.length, 'insufficient_scope', 'Credential does not allow this circle policy', 403);
  if (usable.some(g => g.limits?.spend_usd_per_month === undefined)) return undefined;
  return { cid: auth.device.payload.cid, limit_microdollars: Math.round(Math.max(...usable.map(g => g.limits.spend_usd_per_month)) * 1e6) };
}

// Circle disclosure controls and announced exits stay open while the dashboard's sign-in gate
// holds a session (requireDashboardUnlocked): the circle itself may be what holds it.
export const CIRCLE_ROUTES = [
  { method: 'POST', path: '/api/v1/service-circles/status', access: 'authorize', handler: 'service-circle-status', billable: 'decision', noStore: true },
  { method: 'POST', path: '/api/v1/service-circles/bind', access: 'authorize', handler: 'service-circle-bind', billable: 'trust_change', noStore: true },
  { method: 'GET', path: '/api/v1/circles/:id/services', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circles/:id/policy', access: 'circles:read', resource: 'id', noStore: true, handler: 'circles', readBudget: 'circle' },
  { method: 'GET', path: '/api/v1/circles', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circle-notices', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circle-notices/:owner/:gate/:change', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circles/:id/change-quote', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circles/:id/changes/:change', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circles/:id/changes', access: SESSION, handler: 'circles', billable: 'trust_change', d37: true, quote: 'circle-change' },
  { method: 'DELETE', path: '/api/v1/circles/:id/changes/:change', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circles/:id', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circles/:id/invitations', access: SESSION, handler: 'circles', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: '/api/v1/circles/:id/invitations/:invitation', access: SESSION, handler: 'circles' },
  { method: 'PUT', path: '/api/v1/circles/:id/members/:member/sharing', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circle-invitations/inspect', access: SESSION, handler: 'circles' },
  { method: 'POST', path: '/api/v1/circle-invitations/accept', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circle-memberships', access: SESSION, handler: 'circles' },
  { method: 'PUT', path: '/api/v1/circle-memberships/:owner/:gate/sharing', access: SESSION, handler: 'circles' },
].map(route => ({ ...route, dashboard: DASHBOARD_UNLOCKED }));

const requireCircles = env => assert(circleGatesAvailable(env), 'not_found', 'Circle gates are not available on this server', 404);

/** POST /api/v1/service-circles/bind: an audience operator attaches a service account to a circle. */
export function serviceCircleBind(route, request, env, auth) {
  requireCircles(env);
  return authorize(request, env, auth, true);
}

/** POST /api/v1/service-circles/status: the attachment, read by its registered audience operator. */
export function serviceCircleStatusRoute(route, request, env, auth) {
  requireCircles(env);
  return serviceCircleStatus(request, env, auth);
}

/** No token in an API URL: membership links use a fragment and send their token in the body. */
export async function circles(route, request, env, auth) {
  requireCircles(env);
  if (request.method === 'GET' && new URL(request.url).pathname.endsWith('/policy')) {
    assert(canAccess(auth, 'circles:read', route.params.id), 'insufficient_scope', 'Credential does not allow this circle policy', 403);
    return rpc(env.ACCOUNTS, auth.account, 'circle-policy', { id: route.params.id });
  }
  assert(canAccess(auth, SESSION), 'session_required', 'Circle membership belongs to the signed-in person', 403);
  const path = new URL(request.url).pathname;
  if (request.method === 'GET' && path.endsWith('/services')) return rpc(env.ACCOUNTS, auth.account, 'service-circle-list', { id: route.params.id });
  if (request.method === 'GET' && path.includes('/circle-notices')) {
    if (!route.params.owner) return rpc(env.ACCOUNTS, auth.account, 'circle-notices');
    await rpc(env.ACCOUNTS, auth.account, 'circle-notice-known', { owner: route.params.owner, gate: route.params.gate, change: route.params.change });
    return rpc(env.ACCOUNTS, route.params.owner, 'circle-change-status', { id: route.params.gate, change: route.params.change, member: auth.account });
  }
  if (request.method === 'GET' && path.endsWith('/change-quote')) return rpc(env.ACCOUNTS, auth.account, 'circle-change-quote', { id: route.params.id });
  if (request.method === 'GET' && route.params.change) return rpc(env.ACCOUNTS, auth.account, 'circle-change-status', { id: route.params.id, change: route.params.change });
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, route.params.id ? 'circle' : path.endsWith('/circles') ? 'circles' : 'circle-memberships', { id: route.params.id });
  if (path.endsWith('/sharing')) {
    const body = await readJson(request, 1024);
    // Disclosure may always stop on an authenticated device, even when re-verification is blocked.
    if (body.enabled !== false) requireRecentSignIn(auth, 'turn circle sharing on');
    return route.params.owner
      ? rpc(env.ACCOUNTS, auth.account, 'circle-consent-sharing', { owner: route.params.owner, gate: route.params.gate, enabled: body.enabled })
      : rpc(env.ACCOUNTS, auth.account, 'circle-sharing', { id: route.params.id, member: route.params.member, enabled: body.enabled });
  }
  if (path.endsWith('/changes')) {
    const body = await readJson(request, 4096);
    // Owner decision 2026-12-02: a valid dashboard device may announce a bounded exit even
    // after losing every other factor. It still cannot remove the circle before the full day.
    if (!(auth.kind === 'device' && body?.delete === true)) requireRecentSignIn(auth, 'change your circle');
    return rpc(env.ACCOUNTS, auth.account, 'circle-change', { id: route.params.id, body, operation: request.headers.get('Idempotency-Key') });
  }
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
  if (request.method === 'DELETE' && route.params.change) return rpc(env.ACCOUNTS, auth.account, 'circle-change-cancel', { id: route.params.id, change: route.params.change });
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'circle-cancel-invitation', { id: route.params.id, invitation: route.params.invitation });
  const body = await readJson(request, 1024);
  return rpc(env.ACCOUNTS, auth.account, 'circle-invite', { id: route.params.id, member: body.account, label: body.label, operation: request.headers.get('Idempotency-Key') });
}

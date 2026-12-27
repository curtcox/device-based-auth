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
  { method: 'POST', path: '/api/v1/service-circles/status', access: 'authorize', bodyResource: 'audience', handler: 'service-circle-status', billable: 'decision', noStore: true },
  { method: 'POST', path: '/api/v1/service-circles/bind', access: 'authorize', bodyResource: 'audience', handler: 'service-circle-bind', billable: 'trust_change', noStore: true },
  { method: 'GET', path: '/api/v1/circles/:id/services', access: SESSION, handler: 'circle-services' },
  { method: 'GET', path: '/api/v1/circles/:id/policy', access: 'circles:read', resource: 'id', noStore: true, handler: 'circle-policy', readBudget: 'circle' },
  { method: 'GET', path: '/api/v1/circles', access: SESSION, handler: 'circles' },
  { method: 'GET', path: '/api/v1/circle-notices', access: SESSION, handler: 'circle-notices' },
  { method: 'GET', path: '/api/v1/circle-notices/:owner/:gate/:change', access: SESSION, handler: 'circle-notice' },
  { method: 'GET', path: '/api/v1/circles/:id/change-quote', access: SESSION, handler: 'circle-change-quote' },
  { method: 'GET', path: '/api/v1/circles/:id/changes/:change', access: SESSION, handler: 'circle-change-status' },
  { method: 'POST', path: '/api/v1/circles/:id/changes', access: SESSION, handler: 'circle-change', billable: 'trust_change', d37: true, quote: 'circle-change' },
  { method: 'DELETE', path: '/api/v1/circles/:id/changes/:change', access: SESSION, handler: 'circle-change-cancel' },
  { method: 'GET', path: '/api/v1/circles/:id', access: SESSION, handler: 'circle' },
  { method: 'POST', path: '/api/v1/circles/:id/invitations', access: SESSION, handler: 'circle-invite', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: '/api/v1/circles/:id/invitations/:invitation', access: SESSION, handler: 'circle-invitation-cancel' },
  { method: 'PUT', path: '/api/v1/circles/:id/members/:member/sharing', access: SESSION, handler: 'circle-member-sharing' },
  { method: 'PUT', path: '/api/v1/circles/:id/members/:member/kind', access: SESSION, handler: 'circle-member-kind' },
  { method: 'POST', path: '/api/v1/circle-invitations/inspect', access: SESSION, handler: 'circle-invitation-inspect' },
  { method: 'POST', path: '/api/v1/circle-invitations/accept', access: SESSION, handler: 'circle-invitation-accept' },
  { method: 'GET', path: '/api/v1/circle-memberships', access: SESSION, handler: 'circle-memberships' },
  { method: 'PUT', path: '/api/v1/circle-memberships/:owner/:gate/sharing', access: SESSION, handler: 'circle-membership-sharing' },
  { method: 'PUT', path: '/api/v1/circle-memberships/:owner/:gate/kind', access: SESSION, handler: 'circle-membership-kind' },
].map(route => ({ ...route, dashboard: DASHBOARD_UNLOCKED }));

/** POST /api/v1/service-circles/bind: an audience operator attaches a service account to a circle. */
const bindServiceCircle = (route, request, env, auth) => authorize(request, env, auth, true);

/** GET …/policy: also for a device credential, whose grant names the circles it may read. */
function readPolicy(route, request, env, auth) {
  assert(canAccess(auth, 'circles:read', route.params.id), 'insufficient_scope', 'Credential does not allow this circle policy', 403);
  return rpc(env.ACCOUNTS, auth.account, 'circle-policy', { id: route.params.id });
}

async function readNotice({ params: { owner, gate, change } }, request, env, auth) {
  await rpc(env.ACCOUNTS, auth.account, 'circle-notice-known', { owner, gate, change });
  return rpc(env.ACCOUNTS, owner, 'circle-change-status', { id: gate, change, member: auth.account });
}

/** Whether a sharing request turns disclosure on or off. */
async function sharingChange(request, auth) {
  const { enabled } = await readJson(request, 1024);
  // Disclosure may always stop on an authenticated device, even when re-verification is blocked.
  if (enabled !== false) requireRecentSignIn(auth, 'turn circle sharing on');
  return enabled;
}

/** What a member is said to be: "agent" only takes away, so it needs no fresh sign-in; "person" gives. */
async function statedKind(request, auth) {
  const { as } = await readJson(request, 1024);
  if (as !== 'agent') requireRecentSignIn(auth, 'say that a circle member is a person');
  return as;
}

async function changeCircle({ params: { id } }, request, env, auth) {
  const body = await readJson(request, 4096);
  // Owner decision 2026-12-02: a valid dashboard device may announce a bounded exit even
  // after losing every other factor. It still cannot remove the circle before the full day.
  if (!(auth.kind === 'device' && body?.delete === true)) requireRecentSignIn(auth, 'change your circle');
  return rpc(env.ACCOUNTS, auth.account, 'circle-change', { id, body, operation: request.headers.get('Idempotency-Key') });
}

/** The invitation a link's token names, for this account: { link, args, as and kind (what its body accepts), info }. */
async function openInvitation(request, env, auth) {
  requireRecentSignIn(auth, 'change your circle');
  const { token, as, kind } = await readJson(request, 4096);
  const link = await verifyToken(token, 'dbac_', env.TOKEN_SIGNING_KEY, 2048);
  assert(link && link.b === auth.account && [link.a, link.g, link.i].every(v => typeof v === 'string'), 'invalid_invitation', 'Invitation is invalid, expired, or for another account', 403);
  const args = { id: link.g, invitation: link.i, member: auth.account, token };
  return { link, args, as, kind, info: await rpc(env.ACCOUNTS, link.a, 'circle-invitation', args) };
}

async function acceptInvitation(route, request, env, auth) {
  const { link, args, as, kind, info } = await openInvitation(request, env, auth);
  // Whoever accepts says what they accept to be, so a page that does not show it cannot accept for them.
  assert(info.joined || !info.as || as === info.as, 'member_kind_mismatch', `This invitation is for ${info.as === 'agent' ? 'a software agent' : 'a person'}; accept it as that (as: "${info.as}")`, 409);
  // Confirming who someone is is another promise than approving what they do.
  assert(info.joined || info.circle.kind !== 'identity' || kind === 'identity', 'invitation_kind_mismatch', 'This invitation asks you to confirm who someone is, not to approve what they do; accept it as that (kind: "identity")', 409);
  await rpc(env.ACCOUNTS, auth.account, 'circle-consent', { owner: link.a, gate: link.g, label: info.circle.label, as: info.as ?? undefined, kind: info.circle.kind });
  return rpc(env.ACCOUNTS, link.a, 'circle-join', args);
}

async function invite({ params: { id } }, request, env, auth) {
  requireRecentSignIn(auth, 'change your circle');
  const body = await readJson(request, 1024);
  return rpc(env.ACCOUNTS, auth.account, 'circle-invite', { id, member: body.account, label: body.label, as: body.as, operation: request.headers.get('Idempotency-Key') });
}

/** Handlers for the signed-in person only. No token in a URL: membership links use a fragment and send theirs in the body. */
const PERSONAL_HANDLERS = {
  circles: ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circles', params),
  circle: ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle', params),
  'circle-services': ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'service-circle-list', params),
  'circle-notices': ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-notices', params),
  'circle-notice': readNotice,
  'circle-memberships': ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-memberships', params),
  'circle-change-quote': ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-change-quote', params),
  'circle-change-status': ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-change-status', params),
  'circle-change': changeCircle,
  'circle-change-cancel': ({ params }, request, env, auth) => { requireRecentSignIn(auth, 'change your circle'); return rpc(env.ACCOUNTS, auth.account, 'circle-change-cancel', params); },
  'circle-member-sharing': async ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-sharing', { ...params, enabled: await sharingChange(request, auth) }),
  'circle-membership-sharing': async ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-consent-sharing', { ...params, enabled: await sharingChange(request, auth) }),
  'circle-member-kind': async ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-member-kind', { ...params, as: await statedKind(request, auth), by: 'owner' }),
  'circle-membership-kind': async ({ params }, request, env, auth) => rpc(env.ACCOUNTS, auth.account, 'circle-membership-kind', { ...params, as: await statedKind(request, auth) }),
  'circle-invite': invite,
  'circle-invitation-cancel': ({ params }, request, env, auth) => { requireRecentSignIn(auth, 'change your circle'); return rpc(env.ACCOUNTS, auth.account, 'circle-cancel-invitation', params); },
  'circle-invitation-inspect': async (route, request, env, auth) => (await openInvitation(request, env, auth)).info,
  'circle-invitation-accept': acceptInvitation
};

const whenAvailable = handler => (route, request, env, auth) => {
  assert(circleGatesAvailable(env), 'not_found', 'Circle gates are not available on this server', 404);
  return handler(route, request, env, auth);
};
const personal = handler => (route, request, env, auth) => {
  assert(canAccess(auth, SESSION), 'session_required', 'Circle membership belongs to the signed-in person', 403);
  return handler(route, request, env, auth);
};
const wrapped = (handlers, wrap) => Object.fromEntries(Object.entries(handlers).map(([name, handler]) => [name, wrap(handler)]));

export const CIRCLE_HANDLERS = wrapped({
  ...wrapped(PERSONAL_HANDLERS, personal),
  'circle-policy': readPolicy,
  'service-circle-bind': bindServiceCircle,
  // The attachment, read by its registered audience operator.
  'service-circle-status': (route, request, env, auth) => serviceCircleStatus(request, env, auth)
}, whenAvailable);

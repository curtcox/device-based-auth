import { beforeEach, afterEach, expect, it } from 'vitest';
import { call, settle, testEnv, newDevice, enroll, meter } from '../test-utils/env.js';
import { asDevice } from '../test-utils/signup.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

let env, t;
const realNow = Date.now, DAY = 86400000;
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });
async function join(id, member) {
  const invited = await call(env, 'POST', `/api/v1/circles/${id}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': member }, body: { account: member, label: `Private ${member}` } });
  expect(invited.status).toBe(200);
  const token = decodeURIComponent(new URL(invited.body.join_url).hash.slice('#circle-join/'.length));
  expect((await call(env, 'POST', '/api/v1/circle-invitations/accept', { auth: member, body: { token } })).status).toBe(200);
}
async function ready() {
  const made = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'Private family', n: 2, min_wait_s: 60 } });
  const id = made.body.id;
  for (const member of ['bob', 'carol']) await join(id, member);
  expect((await call(env, 'POST', `/api/v1/gates/${id}/activate`, { auth: 'alice', body: {} })).status).toBe(200);
  return id;
}
async function reader(id, { owner = 'alice', action = 'dba:circles:read', aud = ['devicebasedauth.org'] } = {}) {
  const device = await newDevice();
  const { approve } = await enroll(env, owner, device, { aud, grants: [{ actions: [action], resources: [id] }] });
  expect(approve.status, JSON.stringify(approve.body)).toBe(200);
  return asDevice(env, device, approve.body.credential);
}
async function propose(id, change) {
  const quote = await call(env, 'GET', `/api/v1/circles/${id}/change-quote`, { auth: 'alice' });
  const result = await call(env, 'POST', `/api/v1/circles/${id}/changes`, { auth: 'alice', headers: { 'Idempotency-Key': 'change' },
    body: { version: quote.body.version, max_cost_microdollars: quote.body.price_microdollars, ...change } });
  expect(result.status, JSON.stringify(result.body)).toBe(200); await settle(env); return result.body.id;
}

it('reads one owned circle without disclosing its roster or granting dashboard powers', async () => {
  const id = await ready(), as = await reader(id), path = `/api/v1/circles/${id}/policy`;
  const counts = meter(env); counts.reset(); const result = await as('GET', path);
  expect(result.status, JSON.stringify(result.body)).toBe(200);
  expect(result.body).toMatchObject({ version: 1, account: 'alice', checked_at: t, pending_change: null, pending_notice: null,
    gate: { id, kind: 'circle', state: 'active', policy_version: 3, n: 2, min_wait_s: 60, member_count: 2,
      approval_authority_count: 2, receiving_approver_count: 2, receiving_veto_count: 2 } });
  expect(result.headers.get('Cache-Control')).toBe('no-store');
  expect(result.body.cost_microdollars).toBeGreaterThan(0);
  expect(result.headers.get('X-DBA-Cost-Microdollars')).toBe(String(result.body.cost_microdollars));
  expect(result.headers.has('X-DBA-Balance-Microdollars')).toBe(false);
  const used = counts.read();
  expect(used.doRequests, used.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.read.doRequests);
  expect(used.rowWrites).toBeLessThanOrEqual(OPERATIONS.read.rowWrites);
  const text = JSON.stringify(result.body);
  for (const secret of ['Private', 'bob', 'carol', 'members', 'invitations', 'targets', 'join_url', 'token']) expect(text).not.toContain(secret);
  for (const [method, denied] of [['GET', '/api/v1/circles'], ['GET', `/api/v1/circles/${id}`], ['GET', `/api/v1/circles/${id}/change-quote`],
    ['POST', `/api/v1/circles/${id}/invitations`], ['POST', `/api/v1/circles/${id}/changes`], ['GET', '/api/v1/credentials'],
    ['POST', '/api/v1/group-invites/invite_fake/answer']]) {
    expect((await as(method, denied)).status, denied).toBe(403);
  }
  counts.reset();
  expect((await as('GET', '/api/v1/circles/gate_notallowed/policy')).status).toBe(403);
  expect(counts.read().ops).not.toContain('ACCOUNTS:circle-policy');
  expect(counts.read().ops).not.toContain('ACCOUNTS:charge');
});

it('checks the authenticated account namespace, audience and explicit scope', async () => {
  const id = await ready(), path = `/api/v1/circles/${id}/policy`;
  expect((await (await reader(id, { owner: 'bob' }))('GET', path)).status).toBe(404);
  expect((await (await reader(id, { action: 'dba:gates:read' }))('GET', path)).status).toBe(403);
  expect((await (await reader(id, { aud: ['hashbin.org'], action: 'hashbin:content:write' }))('GET', path)).status).toBe(401);
  const key = await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'Policy reader', scopes: ['circles:read'] } });
  expect(key.status, JSON.stringify(key.body)).toBe(200);
  const auth = `ApiKey ${key.body.secret}`;
  expect((await call(env, 'GET', path, { auth })).status).toBe(200);
  expect((await call(env, 'GET', `/api/v1/circles/${id}`, { auth })).status).toBe(403);
});

it('keeps approval authority separate from disclosure and newly consented veto roles', async () => {
  const id = await ready(), as = await reader(id), path = `/api/v1/circles/${id}/policy`;
  await join(id, 'dave');
  await call(env, 'PUT', `/api/v1/circles/${id}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  expect((await as('GET', path)).body.gate).toMatchObject({ n: 2, member_count: 3, approval_authority_count: 2, receiving_approver_count: 1, receiving_veto_count: 2 });
  await propose(id, { enable_members: ['dave'] });
  t += DAY;
  expect((await as('GET', path)).body.gate).toMatchObject({ policy_version: 5, approval_authority_count: 3, receiving_approver_count: 2 });
});

it.each([{ n: 1, remove_members: ['bob'] }, { delete: true }])('projects a due policy across restart without committing or authorizing: %j', async change => {
  const id = await ready(), changeId = await propose(id, change);
  let object = env.ACCOUNTS.get('alice');
  t += DAY - 1;
  const waiting = await object.op_circle_policy({ id }, t);
  expect(waiting.gate).toMatchObject({ policy_version: 3, n: 2, state: 'active', member_count: 2 });
  expect(waiting.pending_change).toMatchObject({ id: changeId, status: 'waiting', weakening: true, announced_at: t - DAY + 1, effective_at: t + 1 });
  expect(JSON.stringify(waiting)).not.toContain('bob');
  t++; env.ACCOUNTS.restart('alice'); object = env.ACCOUNTS.get('alice');
  const before = await object.storage.list(), snapshot = await object.op_circle_policy({ id }, t);
  expect(snapshot.gate).toMatchObject({ policy_version: 4, state: change.delete ? 'deleted' : 'active', member_count: change.delete ? 0 : 1 });
  expect(snapshot.pending_change).toBeNull();
  expect(await object.storage.list()).toEqual(before);
  const committed = await call(env, 'GET', `/api/v1/circles/${id}`, { auth: 'alice' });
  expect(committed.body).toMatchObject({ state: snapshot.gate.state, n: snapshot.gate.n });
  expect((await object.storage.get(`gate:${id}`)).policy_version).toBe(snapshot.gate.policy_version);
  expect((await object.storage.get(`circle-change:${changeId}`)).status).toBe('applied');
});

it('reports cancellation without removing the stronger policy', async () => {
  const id = await ready(), as = await reader(id), path = `/api/v1/circles/${id}/policy`;
  const change = await propose(id, { n: 1 });
  expect((await as('GET', path)).body.pending_change).toMatchObject({ id: change, status: 'waiting' });
  await call(env, 'DELETE', `/api/v1/circles/${id}/changes/${change}`, { auth: 'alice' });
  t += DAY;
  const snapshot = await env.ACCOUNTS.get('alice').op_circle_policy({ id }, t);
  expect(snapshot.gate).toMatchObject({ n: 2, member_count: 2, policy_version: 3 });
  expect(snapshot.pending_change).toBeNull();
});

it('reports immediate strengthening without guessing unavailable pending state', async () => {
  const id = await ready(), as = await reader(id), path = `/api/v1/circles/${id}/policy`;
  const changed = await propose(id, { min_wait_s: 120 });
  expect((await as('GET', path)).body.gate).toMatchObject({ policy_version: 4, min_wait_s: 120 });
  const storage = env.ACCOUNTS.get('alice').storage;
  const gate = await storage.get(`gate:${id}`);
  gate.pending_change = changed; await storage.put(`gate:${id}`, gate);
  expect((await as('GET', path)).body.code).toBe('circle_policy_unavailable');
  await storage.delete(`circle-change:${changed}`);
  expect((await as('GET', path)).status).toBe(409);
});

it('atomically caps concurrent device policy reads without spending an unrelated grant budget', async () => {
  t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1) - 30000;
  const id = await ready(), device = await newDevice();
  const cap = price('read') / 1e6;
  const { approve } = await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [
    { actions: ['dba:circles:read'], resources: [id], limits: { spend_usd_per_month: cap } },
    { actions: ['dba:circles:read'], resources: ['gate_unrelated'], limits: { spend_usd_per_month: 1 } },
  ] });
  expect(approve.status).toBe(200);
  const as = asDevice(env, device, approve.body.credential), counts = meter(env);
  const results = await Promise.all([as('GET', `/api/v1/circles/${id}/policy`), as('GET', `/api/v1/circles/${id}/policy`)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 402]);
  expect(results.find(r => r.status === 402).body.code).toBe('credential_budget_reached');
  expect(counts.read().rowWrites).toBeLessThanOrEqual(2 * OPERATIONS.read.rowWrites);
  expect((await as('GET', `/api/v1/circles/${id}/policy`)).status).toBe(402);
  // A new UTC month restores the grant's read allowance; a restart does not reset it.
  env.ACCOUNTS.restart('alice');
  expect((await as('GET', `/api/v1/circles/${id}/policy`)).status).toBe(402);
  t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1);
  expect((await as('GET', `/api/v1/circles/${id}/policy`)).status).toBe(200);
});

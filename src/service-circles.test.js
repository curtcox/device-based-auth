import { beforeEach, afterEach, expect, it } from 'vitest';
import { call, settle, testEnv, meter } from '../test-utils/env.js';
import { serviceCircle } from '../test-utils/service-circles.js';
import { serviceCircleResource } from './durable-objects/service-circles.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';
import { asDevice } from '../test-utils/signup.js';

let env, t;
const realNow = Date.now;
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'operator', 'dave']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });

it('quotes the binding price without writing, separates bind from enforce, and refuses bearer consent', async () => {
  const s = await serviceCircle(env);
  const quote = await s.operator('/api/v1/service-circles/bind?dry_run=1', {});
  expect(quote.body).toMatchObject({ dry_run: true, price_microdollars: price('trust_change') });
  expect((await s.status()).status).toBe(404);
  expect((await s.operator('/api/v1/authorize', { audience: 'hashbin.org', action: 'hashbin:circle:manage', resource: s.resource, service_circle: s.binding })).body.code).toBe('invalid_circle_binding');
  const device = asDevice(env, s.initial.device, s.initial.token);
  const token = await device('POST', '/api/v1/token', { body: { audience: 'hashbin.org' } });
  expect(token.status, JSON.stringify(token.body)).toBe(200);
  const denied = await s.operator('/api/v1/service-circles/bind', { credential: token.body.access_token, audience: 'hashbin.org', action: 'hashbin:circle:manage', resource: s.resource, service_circle: s.binding });
  expect(denied.body).toMatchObject({ allow: false, code: 'proof_required' });
  expect((await s.status()).status).toBe(404);
});

it('atomically binds exact management consent, returns no roster, survives restart and cannot be overwritten', async () => {
  const s = await serviceCircle(env), counts = meter(env); counts.reset();
  const r = await s.ask(); expect(r.status, JSON.stringify(r.body)).toBe(200);
  expect(r.body).toMatchObject({ allow: true, expires_in: 0, cost_microdollars: price('trust_change'), account: 'alice', circle_binding: { id: s.binding.binding, service_account: 'hashbin_alice', gate: s.gate, state: 'active' }, circle_policy: { gate: { n: 2, min_wait_s: 60 } } });
  const used = counts.read();
  expect(used.doRequests, used.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests);
  expect(used.rowWrites + 2).toBeLessThanOrEqual(OPERATIONS.trust_change.rowWrites);
  expect(JSON.stringify(r.body)).not.toMatch(/bob|carol/);
  env.ACCOUNTS.restart('alice');
  expect((await s.status()).body.binding).toEqual(r.body.circle_binding);
  const list = await call(env, 'GET', `/api/v1/circles/${s.gate}/services`, { auth: 'alice' });
  expect(list.body.bindings).toEqual([r.body.circle_binding]);
  const replacement = { ...s.binding, binding: crypto.randomUUID() };
  expect((await s.ask({ service_circle: replacement, resource: serviceCircleResource(replacement) })).body.code).toBe('circle_binding_exists');
  expect((await s.ask({ service_circle: { ...s.binding, service_account: 'another' }, resource: serviceCircleResource({ ...s.binding, service_account: 'another' }) })).body.code).toBe('circle_binding_unavailable');
  counts.reset(); const status = await s.status(); expect(status.status).toBe(200);
  expect(status.body.cost_microdollars).toBe(price('decision'));
  expect(status.headers.get('Cache-Control')).toContain('no-store');
  expect(counts.read().doRequests).toBeLessThanOrEqual(OPERATIONS.decision.doRequests);
  expect(counts.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.decision.rowWrites);
});

it('requires the exact binding resource and original operator, without creating a row on a static denial', async () => {
  const s = await serviceCircle(env);
  expect((await s.ask({ resource: s.gate })).body.code).toBe('invalid_circle_binding');
  const altered = { ...s.binding, service_account: 'victim' };
  expect((await s.ask({ service_circle: altered, resource: serviceCircleResource(altered) })).body.allow).toBe(false);
  expect((await s.status({ binding: altered.binding })).status).toBe(404);
  expect((await s.ask({ service_circle: { ...s.binding, mode: 'enforce' }, action: 'hashbin:content:write', resource: 'file' })).body.code).toBe('circle_binding_unavailable');
  expect((await s.ask({ service_circle: { ...s.binding, gate: 'owner' } })).body.code).toBe('invalid_circle_binding');
  expect((await s.ask({ service_circle: { ...s.binding, extra: true } })).body.code).toBe('invalid_circle_binding');
  expect((await s.status({}, 'dave')).status).toBe(403);
  const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'dave', body: { name: 'wrong owner', scopes: ['authorize'] } })).body.secret;
  expect((await s.status({}, `ApiKey ${key}`)).status).toBe(403);
  expect((await s.ask()).body.allow).toBe(true);
  expect((await s.status({ account: 'dave' })).status).toBe(404);
});

it('adds a mandatory circle to old ungated and owner-alternative credentials, waits, and spends each approval once', async () => {
  const s = await serviceCircle(env); expect((await s.ask()).body.allow).toBe(true);
  const identity = await s.credential([{ actions: ['hashbin:content:write'], require: { gates: [{ any: [s.gate, 'owner'], timeout_s: 300 }], gates_reuse_s: 300 } }]);
  const ask = (who = identity) => s.ask({ identity: who, service_circle: { ...s.binding, mode: 'enforce' }, action: 'hashbin:content:write', resource: 'fixed-file' });
  const pending = await ask(); expect(pending.body.code).toBe('gate_pending'); await settle(env);
  expect((await call(env, 'POST', `/api/v1/gate-requests/${pending.body.gate_request.id}/answer`, { auth: 'alice', body: { gate: s.gate, decision: 'allow' } })).status).toBe(403);
  for (const auth of ['bob', 'carol']) {
    for (const item of (await call(env, 'GET', '/api/v1/group-invites', { auth })).body.items) expect((await call(env, 'POST', `/api/v1/group-invites/${item.id}/answer`, { auth, body: { decision: 'allow' } })).status).toBe(200);
  }
  expect((await ask()).body.code).toBe('gate_pending'); t += 60000;
  const allowed = await ask(); expect(allowed.body).toMatchObject({ allow: true, expires_in: 0, circle_binding: { id: s.binding.binding } });
  expect((await ask()).body.allow).toBe(false);
  const old = await s.credential([{ actions: ['hashbin:content:write'] }]);
  expect((await ask(old)).body.code).toBe('gate_pending');
});

it('fails closed on unavailable disclosure, pending changes, unknown bindings and permanent history capacity', async () => {
  const s = await serviceCircle(env);
  const pending = await s.propose({ min_wait_s: 0 }); expect(pending.status).toBe(200);
  expect((await s.ask()).body.code).toBe('circle_binding_unavailable');
  await call(env, 'DELETE', `/api/v1/circles/${s.gate}/changes/${pending.body.id}`, { auth: 'alice' });
  await call(env, 'PUT', `/api/v1/circles/${s.gate}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  expect((await s.ask()).body.code).toBe('circle_binding_unavailable');
  const store = env.ACCOUNTS.get('alice').storage, gate = await store.get(`gate:${s.gate}`);
  gate.members.forEach(m => { m.sharing = true; }); await store.put(`gate:${s.gate}`, gate);
  for (let i = 0; i < 32; i++) await store.put(`service-circle:history-${i}`, { state: 'released' });
  expect((await s.ask()).body.code).toBe('circle_binding_limit');
  expect((await store.list({ prefix: 'service-circle:' })).size).toBe(32);
});

it('answers in production, and the circles flag turns every new API off', async () => {
  const s = await serviceCircle(env); env.ENVIRONMENT = 'production';
  expect((await s.ask()).body.allow).toBe(true);
  env.PROVIDER_FLAGS = '{"circles":false}';
  expect((await s.ask()).status).toBe(404);
  expect((await s.status()).status).toBe(404);
  expect((await call(env, 'GET', `/api/v1/circles/${s.gate}/services`, { auth: 'alice' })).status).toBe(401);
});

it('reports only this attachment release with full server timing, cancellation and due-state projection', async () => {
  const s = await serviceCircle(env); expect((await s.ask()).body.allow).toBe(true);
  expect((await s.status()).body.release).toBeNull();
  const other = crypto.randomUUID(), store = env.ACCOUNTS.get('alice').storage;
  await store.put(`service-circle:${other}`, { id: other, gate: s.gate, audience: 'hashbin.org', service_account: 'other_hashbin', state: 'active', created_at: t });
  const unrelated = await s.propose({ detach_service: other }); expect(unrelated.status).toBe(200);
  expect((await s.status()).body.release).toBeNull();
  await call(env, 'DELETE', `/api/v1/circles/${s.gate}/changes/${unrelated.body.id}`, { auth: 'alice' });
  const proposed = await s.propose({ detach_service: s.binding.binding }); expect(proposed.status).toBe(200);
  const count = meter(env); count.reset();
  const reviewed = await s.status();
  expect(reviewed.body.release).toMatchObject({ id: proposed.body.id, kind: 'detach-service', status: 'waiting', announced_at: t, effective_at: t + 86400000, delivery_failed: false });
  expect(reviewed.body.binding.state).toBe('active');
  expect(JSON.stringify(reviewed.body)).not.toMatch(/bob|carol/);
  expect(count.read().doRequests).toBeLessThanOrEqual(OPERATIONS.decision.doRequests);
  expect(count.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.decision.rowWrites);
  t += 86399999; expect((await s.status()).body.binding.state).toBe('active');
  t++; env.ACCOUNTS.restart('alice');
  const released = await s.status(); expect(released.body.binding.state).toBe('released'); expect(released.body.release).toBeNull();
});

it('identifies circle deletion as releasing this account, and a cancelled release disappears', async () => {
  const s = await serviceCircle(env); await s.ask();
  const change = await s.propose({ delete: true });
  expect((await s.status()).body.release).toMatchObject({ id: change.body.id, kind: 'delete-circle', effective_at: t + 86400000 });
  await call(env, 'DELETE', `/api/v1/circles/${s.gate}/changes/${change.body.id}`, { auth: 'alice' });
  const status = await s.status(); expect(status.body.release).toBeNull(); expect(status.body.binding.state).toBe('active');
});

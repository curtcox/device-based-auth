import { beforeEach, afterEach, expect, it } from 'vitest';
import { call, settle, testEnv, meter } from '../test-utils/env.js';
import { serviceCircle } from '../test-utils/service-circles.js';
import { OPERATIONS } from './utils/cost-policy.js';

let env, t;
const realNow = Date.now, DAY = 86400000;
beforeEach(async () => {
  t = Date.UTC(2026, 10, 30, 12); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });
const list = s => call(env, 'GET', `/api/v1/circles/${s.gate}/services`, { auth: 'alice' });

it.each(['detach', 'delete'])('releases on an announced %s only after the full server day, even with a late alarm and restart', async operation => {
  const s = await serviceCircle(env); expect((await s.ask()).body.allow).toBe(true);
  // Include the deletion path that removes sign-in settings and the month-boundary charge.
  await env.ACCOUNTS.get('alice').storage.put('signin_gates', { dashboard: [{ any: [s.gate], timeout_s: 300 }] });
  const r = await s.propose(operation === 'detach' ? { detach_service: s.binding.binding } : { delete: true });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const change = (await call(env, 'GET', `/api/v1/circles/${s.gate}/changes/${r.body.id}`, { auth: 'alice' })).body;
  expect(change).toMatchObject({ status: 'waiting', announced_at: t, effective_at: t + DAY });
  const notice = (await call(env, 'GET', '/api/v1/circle-notices', { auth: 'bob' })).body.items[0];
  if (operation === 'detach') expect(notice.summary.detach_service).toEqual({ id: s.binding.binding, audience: 'hashbin.org', service_account: 'hashbin_alice' });
  t += DAY - 1;
  expect((await s.status()).body.binding.state).toBe('active');
  t++; env.ACCOUNTS.restart('alice');
  const counts = meter(env); counts.reset(); const released = await s.status();
  expect(released.body.binding).toMatchObject({ id: s.binding.binding, state: 'released', released_at: t });
  expect(counts.read().doRequests).toBeLessThanOrEqual(OPERATIONS.decision.doRequests);
  expect(counts.read().rowWrites, JSON.stringify(counts.read())).toBeLessThanOrEqual(OPERATIONS.decision.rowWrites);
  expect((await list(s)).body.bindings).toEqual([released.body.binding]);
  expect((await s.ask()).body.code).toBe('circle_binding_unavailable');
  expect((await s.ask({ service_circle: { ...s.binding, mode: 'enforce' }, action: 'hashbin:content:write', resource: 'file' })).body.code).toBe('circle_binding_unavailable');
});

it('can cancel a detach without changing protection; a replay cannot detach later', async () => {
  const s = await serviceCircle(env); await s.ask();
  const r = await s.propose({ detach_service: s.binding.binding });
  expect((await call(env, 'DELETE', `/api/v1/circles/${s.gate}/changes/${r.body.id}`, { auth: 'alice' })).body.status).toBe('cancelled');
  t += 2 * DAY; env.ACCOUNTS.restart('alice');
  expect((await s.status()).body.binding.state).toBe('active');
  expect((await s.ask({ service_circle: { ...s.binding, mode: 'enforce' }, action: 'hashbin:content:write', resource: 'file' })).body.code).toBe('gate_pending');
});

it('never starts the release clock when a required durable announcement fails', async () => {
  const s = await serviceCircle(env); await s.ask();
  const get = env.ACCOUNTS.get.bind(env.ACCOUNTS);
  env.ACCOUNTS.get = account => {
    const object = get(account); if (account !== 'carol') return object;
    return { fetch: async request => (await request.clone().json()).op === 'circle-notice' ? new Response('offline', { status: 503 }) : object.fetch(request) };
  };
  const r = await s.propose({ detach_service: s.binding.binding });
  for (let i = 0; i < 2; i++) { t += 60000; await get('alice').alarm(); await settle(env); }
  t += 2 * DAY; env.ACCOUNTS.get = get; env.ACCOUNTS.restart('alice');
  expect((await s.status()).body.binding.state).toBe('active');
  const change = (await call(env, 'GET', `/api/v1/circles/${s.gate}/changes/${r.body.id}`, { auth: 'alice' })).body;
  expect(change).toMatchObject({ status: 'announcing', effective_at: null, delivery: { failed: true } });
});

it('does not let stopping disclosure, malformed edits or another account release the binding', async () => {
  const s = await serviceCircle(env); await s.ask();
  expect((await s.propose({ detach_service: s.binding.binding, n: 1 })).body.code).toBe('invalid_change');
  expect((await s.propose({ detach_service: crypto.randomUUID() })).status).toBe(404);
  expect((await s.propose({ detach_service: s.binding.binding, delete: true })).body.code).toBe('invalid_change');
  await call(env, 'PUT', `/api/v1/circles/${s.gate}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  expect((await s.status()).body.binding.state).toBe('active');
  expect((await s.ask({ service_circle: { ...s.binding, mode: 'enforce' }, action: 'hashbin:content:write', resource: 'file' })).body.code).toBe('circle_binding_unavailable');
  expect((await call(env, 'GET', `/api/v1/circles/${s.gate}/services`, { auth: 'bob' })).status).toBe(404);
});

import { beforeEach, afterEach, expect, it } from 'vitest';
import { call, settle, testEnv, meter, newDevice, setFunds } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';
import { asDevice } from '../test-utils/signup.js';
import { gateHelpers } from '../test-utils/gates.js';

let env, t;
const realNow = Date.now, DAY = 86400000;
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });
async function join(gate, member) {
  const r = await call(env, 'POST', `/api/v1/circles/${gate}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': member }, body: { account: member, label: member } });
  expect(r.status).toBe(200);
  const token = decodeURIComponent(new URL(r.body.join_url).hash.slice('#circle-join/'.length));
  const accepted = await call(env, 'POST', '/api/v1/circle-invitations/accept', { auth: member, body: { token } });
  expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
}
async function ready() {
  const r = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'My circle', n: 2, min_wait_s: 60 } });
  const id = r.body.id; for (const m of ['bob', 'carol']) await join(id, m);
  expect((await call(env, 'POST', `/api/v1/gates/${id}/activate`, { auth: 'alice', body: {} })).status).toBe(200);
  return id;
}
const circle = async id => (await call(env, 'GET', `/api/v1/circles/${id}`, { auth: 'alice' })).body;
const status = async (id, change) => (await call(env, 'GET', `/api/v1/circles/${id}/changes/${change}`, { auth: 'alice' })).body;
async function propose(id, change, operation = 'change') {
  const q = (await call(env, 'GET', `/api/v1/circles/${id}/change-quote`, { auth: 'alice' })).body;
  return call(env, 'POST', `/api/v1/circles/${id}/changes`, { auth: 'alice', headers: { 'Idempotency-Key': operation }, body: { version: q.version, max_cost_microdollars: q.price_microdollars, ...change } });
}
const notices = async auth => (await call(env, 'GET', '/api/v1/circle-notices', { auth })).body.items;

it('announces removal, waits the full server day, then applies without old-circle approval', async () => {
  const id = await ready(); const r = await propose(id, { n: 1, remove_members: ['bob'] });
  expect(r.status, JSON.stringify(r.body)).toBe(200); expect(r.body.cost_microdollars).toBe(price('trust_change') + 2 * price('group_invite'));
  await settle(env); const change = await status(id, r.body.id);
  expect(change).toMatchObject({ status: 'waiting', effective_at: t + DAY, delivery: { reached: 2, waiting: 0 } });
  expect(await notices('bob')).toHaveLength(1); expect(await notices('carol')).toHaveLength(1);
  t += DAY - 1; expect((await circle(id)).members).toHaveLength(2);
  env.ACCOUNTS.restart('alice'); t++;
  const applied = await circle(id); expect(applied.n).toBe(1); expect(applied.members.map(m => m.account)).toEqual(['carol']);
  expect((await status(id, r.body.id)).status).toBe('applied');
  const memberView = await call(env, 'GET', `/api/v1/circle-notices/alice/${id}/${r.body.id}`, { auth: 'bob' });
  expect(memberView.body.change).toMatchObject({ removed_members: 1 }); expect(memberView.body.change.remove_members).toBeUndefined();
  expect((await call(env, 'GET', `/api/v1/circle-notices/alice/${id}/${r.body.id}`, { auth: 'dave' })).status).toBe(404);
});

it('cancels weakening immediately, rejects stale edits and does not resurrect an idempotent replay', async () => {
  const id = await ready(); const r = await propose(id, { n: 1 }); await settle(env);
  const cancel = await call(env, 'DELETE', `/api/v1/circles/${id}/changes/${r.body.id}`, { auth: 'alice' }); expect(cancel.body.status).toBe('cancelled');
  const replay = await propose(id, { n: 1 }); expect(replay.body).toMatchObject({ status: 'cancelled', cost_microdollars: 0 });
  expect((await propose(id, { min_wait_s: 0 })).body.code).toBe('idempotency_conflict');
  t += DAY; expect((await circle(id)).n).toBe(2);
  const stale = await call(env, 'POST', `/api/v1/circles/${id}/changes`, { auth: 'alice', headers: { 'Idempotency-Key': 'stale' }, body: { version: 0, max_cost_microdollars: 10000, n: 1 } });
  expect(stale.body.code).toBe('stale_circle');
});

it('applies strengthening immediately and invalidates an approval not yet consumed', async () => {
  const id = await ready(); const { asker } = gateHelpers(() => env);
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [id], timeout_s: 600 }] } }]);
  await ask(); await settle(env);
  for (const auth of ['bob', 'carol']) {
    const item = (await call(env, 'GET', '/api/v1/group-invites', { auth })).body.items[0];
    await call(env, 'POST', `/api/v1/group-invites/${item.id}/answer`, { auth, body: { decision: 'allow' } });
  }
  const r = await propose(id, { min_wait_s: 120 }); expect(r.body.status).toBe('applied');
  expect((await circle(id)).min_wait_s).toBe(120);
  t += 60000; expect((await ask()).code).toBe('gate_denied');
});

it('activates a newly consented helper’s approval power only after a separately announced day', async () => {
  const id = await ready(); await join(id, 'dave');
  const r = await propose(id, { enable_members: ['dave'] }); await settle(env);
  t += DAY - 1; expect((await circle(id)).members.find(m => m.account === 'dave').approval_announced).toBe(false);
  t++; expect((await circle(id)).members.find(m => m.account === 'dave').approval_announced).toBe(true);
  expect((await status(id, r.body.id)).status).toBe('applied');
});

it('stops disclosure immediately during removal without shortening its wait', async () => {
  const id = await ready();
  await call(env, 'PUT', `/api/v1/circles/${id}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  const r = await propose(id, { n: 1, remove_members: ['bob'] }); expect(r.body.cost_microdollars).toBe(price('trust_change') + price('group_invite'));
  await settle(env); expect(await notices('bob')).toEqual([]); expect(await notices('carol')).toHaveLength(1);
  expect((await circle(id)).members).toHaveLength(2); expect((await status(id, r.body.id)).effective_at).toBe(t + DAY);
});

it('keeps the clock stopped on a failed announcement and bounds retries across restart', async () => {
  const id = await ready(); const get = env.ACCOUNTS.get.bind(env.ACCOUNTS);
  env.ACCOUNTS.get = account => {
    const object = get(account); if (account !== 'carol') return object;
    return { fetch: async request => (await request.clone().json()).op === 'circle-notice' ? new Response('offline', { status: 503 }) : object.fetch(request) };
  };
  const r = await propose(id, { n: 1 }); await settle(env);
  expect(await status(id, r.body.id)).toMatchObject({ status: 'announcing', effective_at: null, delivery: { reached: 1, waiting: 1, attempts: 1 } });
  for (let attempt = 2; attempt <= 3; attempt++) { t += 60000; env.ACCOUNTS.restart('alice'); await get('alice').alarm(); await settle(env); }
  expect((await status(id, r.body.id)).delivery).toMatchObject({ attempts: 3, failed: true });
  env.ACCOUNTS.get = get; t += 2 * DAY; await get('alice').alarm();
  expect((await circle(id)).n).toBe(2); expect((await status(id, r.body.id)).effective_at).toBeNull();
  expect(await notices('bob')).toHaveLength(1);
});

it('quotes all notices and makes no partial change when funding or the reviewed price is short', async () => {
  const id = await ready();
  const dry = await call(env, 'POST', `/api/v1/circles/${id}/changes?dry_run=1`, { auth: 'alice' }); expect(dry.body.price_microdollars).toBe(price('trust_change') + 2 * price('group_invite'));
  expect((await propose(id, { n: 1, max_cost_microdollars: price('trust_change') + 2 * price('group_invite') - 1 })).body.code).toBe('price_changed');
  await setFunds(env, 'alice', price('trust_change') + 2 * price('group_invite') - 1);
  expect((await propose(id, { n: 1 })).status).toBe(402);
  expect((await circle(id)).pending_change).toBeNull(); expect(await notices('bob')).toEqual([]);
});

it('protects deletion until the announced day and leaves old gate references denied', async () => {
  const id = await ready(); const r = await propose(id, { delete: true }); await settle(env);
  expect((await circle(id)).state).toBe('active'); t += DAY;
  expect((await circle(id)).state).toBe('deleted'); expect((await status(id, r.body.id)).status).toBe('applied');
  expect((await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'A fresh circle', n: 1 } })).status).toBe(200);
});

it('fits a change and durable notices in their prepaid existing price families', async () => {
  const id = await ready(); const q = (await call(env, 'GET', `/api/v1/circles/${id}/change-quote`, { auth: 'alice' })).body;
  const counts = meter(env); counts.reset();
  const r = await call(env, 'POST', `/api/v1/circles/${id}/changes`, { auth: 'alice', headers: { 'Idempotency-Key': 'metered' }, body: { version: q.version, max_cost_microdollars: q.price_microdollars, n: 1 } });
  expect(r.status).toBe(200); await settle(env); const used = counts.read();
  expect(used.doRequests + 3, used.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests + 2 * OPERATIONS.group_invite.doRequests);
  expect(used.rowWrites + 9).toBeLessThanOrEqual(OPERATIONS.trust_change.rowWrites + 2 * OPERATIONS.group_invite.rowWrites);
});

it('lets the owner leave an applied strengthening even if its supplementary announcements fail', async () => {
  const id = await ready(); const get = env.ACCOUNTS.get.bind(env.ACCOUNTS);
  env.ACCOUNTS.get = account => {
    const object = get(account); if (account !== 'carol') return object;
    return { fetch: async request => (await request.clone().json()).op === 'circle-notice' ? new Response('offline', { status: 503 }) : object.fetch(request) };
  };
  const stronger = await propose(id, { min_wait_s: 120 }); await settle(env);
  for (let i = 0; i < 2; i++) { t += 60000; await get('alice').alarm(); await settle(env); }
  expect((await circle(id)).pending_notice).toBeNull(); expect((await status(id, stronger.body.id)).delivery.failed).toBe(true);
  const remove = await propose(id, { delete: true }, 'leave'); expect(remove.status).toBe(200);
});

it('keeps the circle and its announced deadline through real recovery onto a dashboard device', async () => {
  const id = await ready(); const pending = await propose(id, { n: 1 }); await settle(env);
  const codes = (await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' })).body.codes;
  const phone = await newDevice();
  const recovered = await call(env, 'POST', '/api/v1/recover', { body: { account: 'alice', via: 'code', code: codes[0], request: await phone.enrollRequest({ device: { name: 'Recovered phone', kind: 'browser' } }) } });
  expect(recovered.status, JSON.stringify(recovered.body)).toBe(200);
  const as = asDevice(env, phone, recovered.body.credential);
  expect((await as('GET', `/api/v1/circles/${id}`)).body).toMatchObject({ n: 2, pending_change: pending.body.id });
  expect((await as('GET', `/api/v1/circles/${id}/changes/${pending.body.id}`)).body.effective_at).toBe(t + DAY);
  expect((await as('DELETE', `/api/v1/gates/${id}`)).body.code).toBe('circle_change_required');
  expect((await as('POST', '/api/v1/gates', { body: { kind: 'circle', label: 'Bypass', n: 1 } })).body.code).toBe('circle_exists');
  const off = await as('PUT', `/api/v1/circles/${id}/members/bob/sharing`, { body: { enabled: false } });
  expect(off.status).toBe(200); expect((await circle(id)).n).toBe(2);
  t += 11 * 60000;
  expect((await as('PUT', `/api/v1/circles/${id}/members/carol/sharing`, { body: { enabled: false } })).status).toBe(200);
  expect((await as('PUT', `/api/v1/circles/${id}/members/carol/sharing`, { body: { enabled: true } })).body.code).toBe('reverification_required');
});

it('allows an authenticated person to leave a circle that withholds dashboard sign-in', async () => {
  const id = await ready();
  expect((await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' })).status).toBe(200);
  expect((await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { dashboard: [{ any: [id], timeout_s: 120 }] } })).status).toBe(200);
  expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice locked' })).body.code).toBe('sign_in_gate_required');
  expect((await call(env, 'GET', '/api/v1/circles', { auth: 'alice locked' })).body.items).toHaveLength(1);
  const q = (await call(env, 'GET', `/api/v1/circles/${id}/change-quote`, { auth: 'alice locked' })).body;
  const proposed = await call(env, 'POST', `/api/v1/circles/${id}/changes`, { auth: 'alice locked', headers: { 'Idempotency-Key': 'bounded-exit' }, body: { version: q.version, max_cost_microdollars: q.price_microdollars, delete: true } });
  expect(proposed.status, JSON.stringify(proposed.body)).toBe(200); await settle(env);
  expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice locked' })).body.code).toBe('sign_in_gate_required');
  t += DAY; await env.ACCOUNTS.get('alice').alarm(); await settle(env);
  expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice locked' })).status).toBe(200);
  expect((await status(id, proposed.body.id)).status).toBe('applied');
});

it('an audience circle requirement rejects old ungated grants and owner-gate alternatives', async () => {
  const id = await ready(); const { asker } = gateHelpers(() => env);
  const ungated = await asker([{ actions: ['hashbin:content:delete'] }]);
  const alternative = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [id, 'owner'], timeout_s: 120 }] } }]);
  const current = (await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body;
  const catalog = current.catalog.map(e => e.action === 'hashbin:content:delete' ? { ...e, gates: { require: true, kinds: ['circle'], fail_open: false } } : e);
  expect((await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { catalog } })).status).toBe(200);
  t += 61000;
  expect(await ungated.ask()).toMatchObject({ allow: false, reasons: ['gate_required'] });
  expect(await alternative.ask()).toMatchObject({ allow: false, reasons: ['gate_required'] });
  const protectedAction = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [id], timeout_s: 120 }] } }]);
  expect((await protectedAction.ask()).code).toBe('gate_pending');
});

it('allows only the full announced exit from an authenticated dashboard device with an older sign-in', async () => {
  const id = await ready(); const phone = await newDevice();
  const codes = (await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' })).body.codes;
  const recovered = await call(env, 'POST', '/api/v1/recover', { body: { account: 'alice', code: codes[0], request: await phone.enrollRequest({ device: { name: 'Only phone', kind: 'browser' } }) } });
  const as = asDevice(env, phone, recovered.body.credential); t += 11 * 60000;
  const quote = (await as('GET', `/api/v1/circles/${id}/change-quote`)).body;
  const body = { version: quote.version, max_cost_microdollars: quote.price_microdollars };
  expect((await as('POST', `/api/v1/circles/${id}/changes`, { body: { ...body, n: 1 } })).body.code).toBe('reverification_required');
  const exit = await as('POST', `/api/v1/circles/${id}/changes`, { headers: { 'Idempotency-Key': 'only-device-exit' }, body: { ...body, delete: true } });
  expect(exit.status, JSON.stringify(exit.body)).toBe(200); await settle(env);
  expect((await circle(id)).state).toBe('active');
  t += DAY - 1; expect((await circle(id)).state).toBe('active');
  t++; expect((await circle(id)).state).toBe('deleted');
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settleTally, runAlarms } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';

// Address lists (B10 N3) and named area lists (^named-area-lists) measured against the
// address_list counts, as in src/cost-counts.test.js, whose harness this repeats.
const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
afterEach(() => { Date.now = realNow; });

async function measured(op) {
  await op();
  t += DAY; await settleTally(env); m.reset();
  const result = await op();
  return { ...m.read(), result };
}

// Both a plain day rollover and archiving a month summary.
describe.each([15, 31])('list costs match the code (starting January %i)', day => {
  beforeEach(async () => {
    t = Date.UTC(2026, 0, day, 12); Date.now = () => t;
    env = await testEnv(); m = meter(env);
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  });
  const within = (op, got, later = { doRequests: 0, rowWrites: 0 }) => {
    expect(got.doRequests + later.doRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
    expect(got.rowWrites + later.rowWrites, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
  };
  const later = (doRequests, rowWrites) => ({ doRequests, rowWrites });
  it('address lists (B10 N3): create, replace, debounced publish, delete and purge; re-signing', async () => {
    const cidrs = Array.from({ length: 1000 }, (_, i) => `10.${i >> 8 & 255}.${i & 255}.0/24`);
    const created = await measured(() => call(env, 'POST', '/api/v1/address-lists', { auth: 'alice', body: { name: 'Office', cidrs } }));
    expect(created.result.status).toBe(200);
    const id = created.result.body.id;
    // Compaction later deletes the charge's ledger row and the audit row (2 rows).
    const create = { doRequests: created.doRequests, rowWrites: created.rowWrites + 2 };
    // A replace within a minute of the last publish is published by the alarm (1 DO request).
    m.reset();
    expect((await call(env, 'PUT', `/api/v1/address-lists/${id}`, { auth: 'alice', body: { cidrs } })).status).toBe(200);
    t += 61000; await runAlarms(env);
    const replaced = m.read();
    within('address_list', replaced, later(1, 2));
    // Delete (free, prepaid by the create): its request, tombstone published by the alarm, purge.
    m.reset();
    await call(env, 'DELETE', `/api/v1/address-lists/${id}`, { auth: 'alice' });
    t += 61000; await runAlarms(env);
    t += 3 * DAY; await runAlarms(env);
    const deleted = m.read();
    within('address_list', { doRequests: create.doRequests + deleted.doRequests, rowWrites: create.rowWrites + deleted.rowWrites, ops: [...created.ops, ...deleted.ops] }, later(1 + 2, 2));
    expect(env.STATUS_BUCKET.objects.has(`v1/addresses/${id}`)).toBe(false);

    // Re-signing: per re-sign one alarm wake-up and at most 2 rows; 1.2 re-signs a day are prepaid.
    const kept = (await call(env, 'POST', '/api/v1/address-lists', { auth: 'alice', body: { name: 'Kept', cidrs } })).body.id;
    const first = env.STATUS_BUCKET.objects.get(`v1/addresses/${kept}`).value;
    m.reset();
    t += 20 * 3600000 + 1000; await runAlarms(env);
    expect(env.STATUS_BUCKET.objects.get(`v1/addresses/${kept}`).value).not.toBe(first);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.address_list_day.rowWrites / 1.2);
  });

  it('named area lists (^named-area-lists) fit the address_list counts: create, replace, delete and purge; re-signing', async () => {
    const areas = Array.from({ length: 200 }, (_, i) => ({ lat: 10 + i / 100, lon: 20 + i / 100, radius_m: 1000 + i }));
    const created = await measured(() => call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body: { name: 'Sites', areas } }));
    expect(created.result.status).toBe(200);
    const id = created.result.body.id;
    const create = { doRequests: created.doRequests, rowWrites: created.rowWrites + 2 };
    m.reset();
    expect((await call(env, 'PUT', `/api/v1/area-lists/${id}`, { auth: 'alice', body: { areas: areas.slice(1) } })).status).toBe(200);
    t += 61000; await runAlarms(env);
    within('address_list', m.read(), later(1, 2));
    m.reset();
    await call(env, 'DELETE', `/api/v1/area-lists/${id}`, { auth: 'alice' });
    t += 61000; await runAlarms(env);
    t += 3 * DAY; await runAlarms(env);
    const deleted = m.read();
    within('address_list', { doRequests: create.doRequests + deleted.doRequests, rowWrites: create.rowWrites + deleted.rowWrites, ops: [...created.ops, ...deleted.ops] }, later(1 + 2, 2));
    expect(env.STATUS_BUCKET.objects.has(`v1/areas/${id}`)).toBe(false);

    const kept = (await call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body: { name: 'Kept', areas } })).body.id;
    const first = env.STATUS_BUCKET.objects.get(`v1/areas/${kept}`).value;
    m.reset();
    t += 20 * 3600000 + 1000; await runAlarms(env);
    expect(env.STATUS_BUCKET.objects.get(`v1/areas/${kept}`).value).not.toBe(first);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.address_list_day.rowWrites / 1.2);
  });

  it('roles (^dp-roles) fit the address_list counts: create, add and remove a device', async () => {
    const dk = c => `dk_${c.repeat(43)}`;
    const members = Array.from({ length: 300 }, (_, i) => `dk_${String(i).padStart(43, '0')}`);
    const created = await measured(() => call(env, 'POST', '/api/v1/roles', { auth: 'alice', body: { name: 'Fleet', max_members: 400, members } }));
    expect(created.result.status).toBe(200);
    within('address_list', created, later(1, 2));
    const { id } = created.result.body; let n = 0;
    const added = await measured(() => call(env, 'PUT', `/api/v1/roles/${id}/members/${dk('AB'[n++])}`, { auth: 'alice' }));
    expect(added.result.status).toBe(200);
    within('address_list', added, later(1, 2));
    const removed = await measured(() => call(env, 'DELETE', `/api/v1/roles/${id}/members/${dk('AB'[--n])}`, { auth: 'alice' }));
    expect(removed.result.status).toBe(200);
    within('address_list', removed, later(1, 2));
  });
});

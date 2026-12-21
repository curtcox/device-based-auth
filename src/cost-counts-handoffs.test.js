import { it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settleTally, newDevice, enroll, setFunds } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { passesFloor } from './utils/pricing.js';
import { sealingKey, sealTo } from '../packages/verify/src/sealed.js';

// A location sample handoff (^location-sample-handoff) measured against location_handoff's counted
// worst case, as in src/cost-counts.test.js: opening, the phone's upload of 1 MiB, the fetch.
const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  env = await testEnv(); m = meter(env);
  await setFunds(env, 'alice', 1_000_000);
});
afterEach(() => { Date.now = realNow; });

it('a handoff (open, a 1 MiB upload, the fetch) fits location_handoff, with compaction later', async () => {
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body;
  const as = async (method, path) => call(env, method, path, { headers: await device.headers(method, path, credential) });
  const seal = await sealingKey();
  const sealed = await sealTo(seal.publicJwk, 'x'.repeat(760 * 1024));
  expect(sealed.length).toBeLessThanOrEqual(1024 * 1024);
  const handoff = async () => {
    const opened = (await as('POST', '/api/v1/location-handoffs')).body;
    const token = opened.link.split('#receive=')[1];
    expect((await call(env, 'POST', '/api/v1/location-handoffs/upload', { body: { token, sealed } })).status).toBe(200);
    return (await as('GET', `/api/v1/location-handoffs/${opened.id}`)).body;
  };
  await handoff();
  t += DAY; await settleTally(env); m.reset();
  expect((await handoff()).status).toBe('received');
  const got = m.read();
  // Later: compaction deletes the ledger, receipt and both audit rows (4) in one wake-up (1 DO request).
  expect(got.doRequests + 1, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.location_handoff.doRequests);
  expect(got.rowWrites + 4).toBeLessThanOrEqual(OPERATIONS.location_handoff.rowWrites);
  expect(passesFloor('location_handoff')).toBe(true);
});

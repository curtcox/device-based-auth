import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settleTally, runAlarms, newDevice, enroll } from '../test-utils/env.js';
import { makeRoot, signedChain } from '../test-utils/ca.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { passesFloor } from './utils/pricing.js';

// Customer CA operations (task B6 CA2) measured against their counted worst case, as in
// src/cost-counts.test.js, whose harness this repeats.
const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  env = await testEnv(); m = meter(env);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

async function measured(op) {
  await op();
  t += DAY; await settleTally(env); m.reset();
  const result = await op();
  return { ...m.read(), result };
}

const within = (op, got, laterRows = 0, laterRequests = 0) => {
  expect(got.doRequests + laterRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
  expect(got.rowWrites + laterRows, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
};

describe('customer CA costs match the code', () => {
  it('create and upload fit ca_create and ca_upload, with compaction and the purge later', async () => {
    let n = 0;
    const created = await measured(() => call(env, 'POST', '/api/v1/cas', { auth: 'alice', body: { label: `CA ${n++}` } }));
    expect(created.result.status).toBe(200);
    // Later: compaction deletes the ledger, receipt and audit rows (3); the purge deletes the
    // record and writes an audit row (2) in one alarm wake-up (1 DO request).
    within('ca_create', created, 5, 1);

    const root = await makeRoot();
    const ca = created.result.body;
    const uploaded = await measured(async () => call(env, 'PUT', `/api/v1/cas/${ca.id}/certificate`, { auth: 'alice', body: { chain: await signedChain(root, ca) } }));
    expect(uploaded.result.status).toBe(200);
    within('ca_upload', uploaded, 5, 1);

    // A device certificate under the CA (CA3) fits the token price's counts, as without one.
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device)).approve.body.credential;
    const ask = async () => call(env, 'POST', '/api/v1/certificate', { headers: await device.headers('POST', '/api/v1/certificate', credential), body: { ca: ca.id } });
    const certificate = await measured(ask);
    expect(certificate.result.status, JSON.stringify(certificate.result.body)).toBe(200);
    within('token', certificate);

    m.reset();
    t += 800 * DAY; await runAlarms(env);
    expect((await call(env, 'GET', '/api/v1/cas', { auth: 'alice' })).body.items).toEqual([]);
    for (const op of ['ca_create', 'ca_upload']) expect(passesFloor(op), op).toBe(true);
  });
});

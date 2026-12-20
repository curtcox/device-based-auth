// Cost counts for optional owner links (spec/home-links.md), beside src/cost-counts.test.js and
// measured the same way: what the code really does must fit the worst cases prices are floored on.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, settleTally } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/index.js';
import { OPERATIONS } from './utils/cost-policy.js';

const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
afterEach(() => { Date.now = realNow; });

/** Run `op` once to warm up, move to the next day, measure it. */
async function measured(op) {
  await op();
  t += DAY; await settleTally(env); m.reset();
  const result = await op();
  return { ...m.read(), result };
}

describe.each([15, 31])('home link costs (starting January %i)', day => {
  beforeEach(async () => {
    t = Date.UTC(2026, 0, day, 12); Date.now = () => t;
    env = await testEnv(); m = meter(env);
    for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  });
  const within = (op, got, later) => {
    expect(got.doRequests + later.doRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
    expect(got.rowWrites + later.rowWrites, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
  };
  const later = (doRequests, rowWrites) => ({ doRequests, rowWrites });

  it('issue, renew and home rules with a link to the device\'s home account (DP1)', async () => {
    const device = await newDevice();
    const home = (await enroll(env, 'bob', device)).approve.body.credential;
    const dk = inspectCredential(home).payload.dk;
    await call(env, 'PUT', '/api/v1/home-rules/hashbin.org', { auth: 'bob', body: { devices: [dk] } });
    let credential;
    const linked = async () => {
      const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], device: { name: 'a', kind: 'cli' }, prior_credential: home, link_home: true }) } });
      const r = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request } });
      expect(r.status).toBe(200); credential = r.body.credential; return r;
    };
    // Charged issue + home_link. Later: issue's own (11, 16), and the revocation telling the home
    // account (1 DO request), which deletes the held entry (1 row).
    const got = await measured(linked);
    expect(got.result.body.cost_microdollars ?? got.result.body.charged).not.toBe(0);
    expect(got.doRequests + 11 + 1, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.issue.doRequests + OPERATIONS.home_link.doRequests);
    expect(got.rowWrites + 16 + 1).toBeLessThanOrEqual(OPERATIONS.issue.rowWrites + OPERATIONS.home_link.rowWrites);
    const { cid } = inspectCredential(credential).payload;
    const path = `/api/v1/credentials/${cid}/renew`;
    within('renew', await measured(async () => { const r = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body: {} }); expect(r.status).toBe(200); credential = r.body.credential; return r; }), later(0, 3));
    // A rule change that revokes held credentials: those revocations were prepaid by their issues.
    let n = 0;
    within('trust_change', await measured(async () => call(env, 'PUT', '/api/v1/home-rules/hashbin.org', { auth: 'bob', body: { devices: n++ ? [dk] : [] } })), later(0, 3));
  });

});

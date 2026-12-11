import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, runAlarms } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { FREE_LEDGER_ISSUES_PER_DAY } from './services/first-party.js';

// Signing in to tally costs nothing, so an account with no DBA allowance can set one there, and
// tally's operator can open the book before DBA has a tally key at all.
const TALLY = { aud: ['tally.devicebasedauth.org'], grants: [{ actions: ['tally:statement:read', 'tally:topup', 'tally:allowance:write'] }] };
let env;
beforeEach(async () => { env = await testEnv(); });

describe('signing in to tally', () => {
  it('is free with no balance, no allowance and tally unreachable, and quotes as free', async () => {
    env.TALLY_KEY = undefined; env.TALLY.down = true;
    const { start, approve } = await enroll(env, 'alice', await newDevice(), TALLY);
    expect(approve).toMatchObject({ status: 200, body: { status: 'approved', cost_microdollars: 0 } });
    expect((await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request: start.request } })).body.price_microdollars).toBe(0);
    const other = await enroll(env, 'alice', await newDevice());
    expect(other.approve.status).toBeGreaterThanOrEqual(400);
  });

  it('is free only for tally alone, and only for a person\'s approval', async () => {
    const both = await enroll(env, 'alice', await newDevice(), { aud: [...TALLY.aud, 'hashbin.org'], grants: [...TALLY.grants, { actions: ['hashbin:content:write'] }] });
    expect(both.approve.status).toBe(402);
    const token = await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'alice', body: { name: 'x', ...TALLY, lifetime_seconds: 3600, max_uses: 9, expires_in_days: 1 } });
    const redeemed = await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: token.body.token, request: await (await newDevice()).enrollRequest({ device: { name: 'a', kind: 'agent' } }) } });
    expect(redeemed.status).toBe(402);
  });

  it('is bounded to a few a day', async () => {
    for (let i = 0; i < FREE_LEDGER_ISSUES_PER_DAY; i++) expect((await enroll(env, 'alice', await newDevice(), TALLY)).approve.status).toBe(200);
    expect((await enroll(env, 'alice', await newDevice(), TALLY)).approve).toMatchObject({ status: 429, body: { code: 'issuance_limit' } });
    await runAlarms(env);
  });

  it('confirms the operator\'s credential free, with the owner approving', async () => {
    env.TALLY_KEY = undefined; env.TALLY.down = true;
    const device = await newDevice();
    const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: TALLY.aud, grants: [{ actions: ['tally:admin'] }], device: { name: 'Laptop', kind: 'cli' } }) } });
    const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request, confirm: { gates: [{ any: ['owner'], timeout_s: 300 }], every_s: 900 } } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const { cid, credential } = approved.body; const path = `/api/v1/credentials/${cid}/confirm`;
    const confirm = async () => (await call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body: {} })).body;
    const pending = await confirm();
    expect(pending.status, JSON.stringify(pending)).toBe('pending');
    const answer = await call(env, 'POST', `/api/v1/gate-requests/${pending.gate_request.id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow', code: pending.gate_request.number } });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await confirm()).toMatchObject({ status: 'confirmed', by_timeout: false, cost_microdollars: 0 });
    expect(price('confirm')).toBeGreaterThan(0);
  });
});

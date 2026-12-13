import { afterEach, beforeEach, expect, it } from 'vitest';
import { testEnv, call, newDevice } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/index.js';

const WINDOW = 96 * 3600;
const realNow = Date.now;
let env, now;
beforeEach(async () => { now = realNow(); Date.now = () => now; env = await testEnv(); });
afterEach(() => { Date.now = realNow; });

async function start(device, approval_timeout_seconds) {
  const request = await device.enrollRequest({ aud: ['tally.devicebasedauth.org'], grants: [{ actions: ['tally:admin'] }], lifetime_seconds: 7 * 86400 });
  return call(env, 'POST', '/api/v1/enrollments', { body: { request, ...(approval_timeout_seconds === undefined ? {} : { approval_timeout_seconds }) } });
}

it('keeps an explicitly long enrollment approvable and pollable after a 95-hour interruption', async () => {
  const result = await start(await newDevice(), WINDOW);
  expect(result.status).toBe(200);
  expect(result.body.expires_in).toBe(WINDOW);
  now += 95 * 3600000;
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: result.body.request } });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  expect(await env.ENROLLMENTS.get(result.body.enrollment_id).storage.getAlarm()).toBe(now + WINDOW * 1000);
  now += 95 * 3600000;
  const poll = new URL(result.body.poll_url);
  expect((await call(env, 'GET', poll.pathname + poll.search)).body.status).toBe('approved');
});

it('preserves the existing enrollment deadline when no extension was requested', async () => {
  expect((await start(await newDevice())).body.expires_in).toBe(900);
});

it('accepts a shorter preference and refuses invalid or over-96-hour approval windows', async () => {
  const device = await newDevice();
  expect((await start(device, 600)).body.expires_in).toBe(600);
  for (const value of [null, 0, -1, WINDOW + 0.5, WINDOW + 1]) {
    expect((await start(device, value)).status).toBe(400);
  }
});

async function confirmable(on_timeout = 'deny') {
  const device = await newDevice();
  const result = await start(device);
  const issued = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: result.body.request,
    confirm: { gates: [{ any: ['owner'], timeout_s: 300, on_timeout }], every_s: 3600 } } });
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  const credential = issued.body.credential;
  const cid = inspectCredential(credential).payload.cid;
  const path = `/api/v1/credentials/${cid}/confirm`;
  return { cid, confirm: async (window = WINDOW) => call(env, 'POST', path, { headers: await device.headers('POST', path, credential), body: window === null ? {} : { approval_timeout_seconds: window } }) };
}

it('keeps confirmation pending across 95 hours and dates approval from the actual answer', async () => {
  const device = await confirmable();
  const first = await device.confirm();
  expect(first.status, JSON.stringify(first.body)).toBe(200);
  expect(first.body.gate_request.entries[0].timeout_s).toBe(WINDOW);
  now += 95 * 3600000;
  const pending = await device.confirm();
  expect(pending.body.status).toBe('pending');
  expect(pending.body.gate_request.id).toBe(first.body.gate_request.id);
  const answer = await call(env, 'POST', `/api/v1/gate-requests/${first.body.gate_request.id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow', number: first.body.gate_request.number } });
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  const approved = await device.confirm();
  expect(approved.body.status).toBe('confirmed');
  const claims = inspectCredential(approved.body.confirmation).payload;
  expect(claims.iat).toBe(Math.floor(now / 1000));
  expect(claims.exp - claims.iat).toBe(3600);
  expect(claims.by_timeout).toBe(false);
});

it('does not extend an explicitly signed automatic-allow deadline', async () => {
  const device = await confirmable('allow');
  const result = await device.confirm();
  expect(result.body.gate_request.entries[0].timeout_s).toBe(300);
});

it('refreshes the DBA account display within a minute after an allowance was added in tally', async () => {
  const first = await call(env, 'GET', '/api/v1/account', { auth: 'alice' });
  expect(first.body.balance_microdollars).toBe(0);
  env.TALLY.fund('alice', 1234567);
  now += 60000;
  const second = await call(env, 'GET', '/api/v1/account', { auth: 'alice' });
  expect(second.body.balance_microdollars).toBe(1234567);
});

it('defaults confirmation approval to 15 minutes without extending signed validity', async () => {
  const device = await confirmable();
  const result = await device.confirm(null);
  expect(result.body.gate_request.entries[0].timeout_s).toBe(900);
});

it('does not turn an old approved gate into a fresh confirmation after interruption', async () => {
  const device = await confirmable();
  const first = await device.confirm();
  const answer = await call(env, 'POST', `/api/v1/gate-requests/${first.body.gate_request.id}/answer`, { auth: 'alice', body: { gate: 'owner', decision: 'allow', number: first.body.gate_request.number } });
  expect(answer.status).toBe(200);
  now += 95 * 3600000;
  const resumed = await device.confirm();
  expect(resumed.body.status).toBe('pending');
  expect(resumed.body.gate_request.id).not.toBe(first.body.gate_request.id);
  expect(resumed.body.confirmation).toBeUndefined();
});

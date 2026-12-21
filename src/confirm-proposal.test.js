// An enrollment request that proposes its periodic confirmation (todo/owner_requests.md, ^enroll-confirm-proposal).
import { beforeEach, expect, it } from 'vitest';
import { testEnv, call, newDevice, setFunds } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/credential.js';

const ASK = { aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], device: { name: 'Laptop', kind: 'desktop' } };
const CONFIRM = { every_s: 86400, timeout_s: 600, on_timeout: 'deny', gates: ['webauthn', 'gate_NotOneOfTheOwners'] };
let env; let device;
beforeEach(async () => { env = await testEnv(); await setFunds(env, 'alice', 1_000_000); device = await newDevice(); });
const start = async extra => call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ ...ASK, ...extra }) } });

it('reaches the approval page as asked, and binds nobody to it', async () => {
  const started = await start({ confirm: CONFIRM });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  const { request } = started.body;
  expect((await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request } })).body.confirm).toEqual(CONFIRM);
  // The owner removed it: only what is approved counts, and the requester hears nothing about gates.
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request } });
  expect(approved.status).toBe(200);
  expect(inspectCredential(approved.body.credential).payload).not.toHaveProperty('confirm');
  const polled = await call(env, 'GET', started.body.poll_url.replace(/^https?:\/\/[^/]+/, ''));
  expect(JSON.stringify(polled.body)).not.toContain('gate_');
});

it('says nothing of confirmation when none is proposed', async () => {
  const { request } = (await start({})).body;
  expect((await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request } })).body).not.toHaveProperty('confirm');
});

it('refuses a proposal it cannot show, and one nobody would see', async () => {
  expect((await start({ confirm: { every_s: 5000 } })).body.code).toBe('invalid_confirm');
  const token = (await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'alice', body: { name: 'Fleet', aud: ASK.aud, grants: ASK.grants } })).body;
  const enrolled = await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: token.token, request: await device.enrollRequest({ ...ASK, confirm: CONFIRM }) } });
  expect(enrolled.body, JSON.stringify(enrolled.body)).toMatchObject({ code: 'invalid_request', error: expect.stringContaining('nobody would see it') });
});

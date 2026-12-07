import { afterEach, beforeEach, expect, it } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { AccountDO } from './durable-objects/account-do.js';
import { atLeastAsStrict } from './durable-objects/gates.js';
import { cleanConfirm } from './services/credentials.js';
import { grantGates, validateGrants } from '../packages/verify/src/grants.js';

let env, t;
const realNow = Date.now;
const { phoneGate, asker } = gateHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const auth of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });
const grant = (gate, extra = {}) => [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 180, min_wait_s: 120, ...extra }] } }];

it('holds an approved request until its server deadline, including after a cold restart', async () => {
  const { gate, as } = await phoneGate(); const { ask } = await asker(grant(gate));
  const first = await ask(); const id = first.gate_request.id;
  const approved = await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
  expect(approved.body).toMatchObject({ status: 'pending', entries: [{ not_before: t + 120000, wait_remaining_s: 120, answer: { decision: 'allow' } }] });
  expect((await ask()).code).toBe('gate_pending');
  const prior = env.ACCOUNTS.get('alice');
  env.ACCOUNTS.objects.set('alice', new AccountDO({ storage: prior.storage }, env));
  t += 119999; expect((await ask()).code).toBe('gate_pending');
  t++; expect(await ask()).toMatchObject({ allow: true, gates: [{ kind: 'dba-device', by: 'answer' }] });
});

it('accepts a veto after early approval while the mandatory wait still runs', async () => {
  const { gate, as } = await phoneGate(); const { ask } = await asker(grant(gate));
  const id = (await ask()).gate_request.id; const path = `/api/v1/gate-requests/${id}/answer`;
  expect((await as('POST', path, { gate, decision: 'allow' })).body.status).toBe('pending');
  t += 30000;
  expect((await as('POST', path, { gate, decision: 'deny' })).body.status).toBe('denied');
  t += 100000; expect((await ask()).code).toBe('gate_denied');
});

it('fails closed if the approving gate is deleted during the wait', async () => {
  const { gate, as } = await phoneGate(); const { ask } = await asker(grant(gate));
  const id = (await ask()).gate_request.id;
  await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
  await call(env, 'DELETE', `/api/v1/gates/${gate}`, { auth: 'alice' });
  t += 120000; expect((await ask()).code).toBe('gate_denied');
});

it('does not turn an unanswered approval into a pass at the minimum wait', async () => {
  const { gate } = await phoneGate(); const { ask } = await asker(grant(gate));
  await ask(); t += 120000; expect((await ask()).code).toBe('gate_pending');
  t += 60000; expect((await ask()).code).toBe('gate_denied');
});

it('cannot waive a pure wait by approving early, while explicit allow-on-timeout still works', async () => {
  const { gate, as } = await phoneGate(); const { ask } = await asker(grant(gate, { timeout_s: 120, on_timeout: 'allow' }));
  const id = (await ask()).gate_request.id;
  await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
  t += 119999; expect((await ask()).code).toBe('gate_pending');
  t++; expect((await ask()).allow).toBe(true);
});

it('preserves waits through grant normalization and confirmation cleaning and detects weakening', () => {
  const gates = [{ any: ['owner'], timeout_s: 180, min_wait_s: 120 }];
  expect(grantGates({ require: { gates } })[0].min_wait_s).toBe(120);
  expect(cleanConfirm({ gates, every_s: 3600 }).gates).toEqual(gates);
  expect(atLeastAsStrict(gates, [{ ...gates[0], min_wait_s: 60 }])).toBe(false);
  expect(atLeastAsStrict(gates, [{ ...gates[0], min_wait_s: 150 }])).toBe(true);
  for (const min_wait_s of [null, false, -1, 1.5, 181]) expect(validateGrants([{ actions: ['x:y'], require: { gates: [{ ...gates[0], min_wait_s }] } }]).length).toBeGreaterThan(0);
});

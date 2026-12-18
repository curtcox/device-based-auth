// Resource-scoped audience routes (done/staged_provisioning.md SP1, ^audience-resources): a device
// whose grant names one audience can create, change, test, read and list that one only.
import { expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { price } from './utils/pricing.js';

const STAGING = 'staging.example.com';
const PRODUCTION = 'example.com';
const audience = (name, namespace) => ({ name, namespace, catalog: [{ action: `${namespace}:report:submit`, description: 'Submit a report' }] });

async function setup() {
  const env = await testEnv({ DOMAIN_FETCH: () => Response.json({ account: 'alice' }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  expect((await call(env, 'POST', '/api/v1/audiences', { auth: 'alice', body: audience(PRODUCTION, 'acme') })).status).toBe(200);
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, {
    aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:read', 'dba:audiences:write'], resources: [STAGING] }]
  });
  const send = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path, approve.body.credential), body });
  return { env, send };
}

it('lets a staging credential create and change its own audience, and nothing else', async () => {
  const { send } = await setup();
  // Another name in the body is refused before any work, dry runs included; the name's case does not matter.
  expect((await send('POST', '/api/v1/audiences?dry_run=1', audience('other.example.com', 'other-ns'))).body.code).toBe('insufficient_scope');
  expect((await send('POST', '/api/v1/audiences', audience('other.example.com', 'other-ns'))).body.code).toBe('insufficient_scope');
  expect((await send('POST', '/api/v1/audiences', { namespace: 'x' })).body.code).toBe('insufficient_scope');
  expect((await send('POST', '/api/v1/audiences?dry_run=1', audience(STAGING, 'acme-staging'))).status).toBe(200);
  const created = await send('POST', '/api/v1/audiences', { ...audience(STAGING.toUpperCase(), 'acme-staging') });
  expect(created.status).toBe(200);
  expect(created.body).toMatchObject({ name: STAGING, owner: 'alice' });

  expect((await send('PATCH', `/api/v1/audiences/${STAGING}`, { description: 'Example (staging)' })).body.description).toBe('Example (staging)');
  expect((await send('PATCH', `/api/v1/audiences/${PRODUCTION}`, { description: 'Taken over' })).body.code).toBe('insufficient_scope');
  expect((await send('POST', `/api/v1/audiences/${PRODUCTION}/webhook-test`, {})).body.code).toBe('insufficient_scope');
  expect((await send('GET', `/api/v1/audiences/${PRODUCTION}/usage`)).body.code).toBe('insufficient_scope');
  expect((await send('GET', `/api/v1/audiences/${STAGING}/usage`)).status).toBe(200);
});

it('lists only the audiences a scoped credential names; the owner still sees all', async () => {
  const { env, send } = await setup();
  expect((await send('GET', '/api/v1/audiences?mine=1')).body.code).toBe('insufficient_scope');
  await send('POST', '/api/v1/audiences', audience(STAGING, 'acme-staging'));
  const scoped = await send('GET', '/api/v1/audiences?mine=1');
  expect(scoped.status).toBe(200);
  expect(scoped.body.items.map(a => a.name)).toEqual([STAGING]);
  const owner = await call(env, 'GET', '/api/v1/audiences?mine=1', { auth: 'alice' });
  expect(owner.body.items.map(a => a.name).sort()).toEqual([PRODUCTION, STAGING]);
});

it('stops a staging credential at its monthly spending limit on audience changes; the owner can go on', async () => {
  const env = await testEnv({ DOMAIN_FETCH: () => Response.json({ account: 'alice' }) });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 5_000_000 } });
  const device = await newDevice();
  const limit = (price('audience') * 1.5) / 1e6; // one change a month
  const { approve } = await enroll(env, 'alice', device, {
    aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:write'], resources: [STAGING], limits: { spend_usd_per_month: limit } }]
  });
  const send = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path, approve.body.credential), body });
  expect((await send('POST', '/api/v1/audiences', audience(STAGING, 'acme-staging'))).status).toBe(200);
  const refused = await send('PATCH', `/api/v1/audiences/${STAGING}`, { description: 'Again' });
  expect(refused).toMatchObject({ status: 402, body: { code: 'credential_budget_reached', spent_microdollars: price('audience'), price_microdollars: price('audience') } });
  expect((await call(env, 'PATCH', `/api/v1/audiences/${STAGING}`, { auth: 'alice', body: { description: 'Again' } })).status).toBe(200);
});

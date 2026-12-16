import { it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { testEnv, call, newDevice, enroll, meter } from '../test-utils/env.js';
import { FREE_PATHS, METER_CHARGE, freeCost } from './utils/free-paths.js';
import { price } from './utils/pricing.js';

// PRINCIPLES.md §4.1.2: free operations are documented with what they cost against what metering
// them would cost. These measure the Durable Object requests and rows each free path really uses
// (like src/cost-counts.test.js does for priced ones) and keep the pricing doc's figures current.
// Secret-scanning reports are measured in src/secret-scanning.test.js.

const GRANTS = [{ actions: ['hashbin:content:write'] }];

it('each free path stays within its counted resources', async () => {
  const env = await testEnv(); const m = meter(env);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device)).approve.body.credential;
  const enrolling = await newDevice();
  const began = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await enrolling.enrollRequest({ aud: ['hashbin.org'], grants: GRANTS }) } });
  const calls = {
    inspect: () => call(env, 'POST', '/api/v1/inspect', { body: { credential } }),
    enrollment_start: async () => call(env, 'POST', '/api/v1/enrollments', { body: { request: await enrolling.enrollRequest({ aud: ['hashbin.org'], grants: GRANTS }) } }),
    enrollment_describe: () => call(env, 'POST', '/api/v1/enrollments/describe', { body: { request: began.body.request } }),
    attestation_challenge: () => call(env, 'POST', '/api/v1/enrollments/attestation-challenge'),
    dpop_nonce: async () => call(env, 'POST', '/api/v1/dpop-nonce', { headers: await device.headers('POST', '/api/v1/dpop-nonce', credential) }),
    signup_start: async () => call(env, 'POST', '/api/v1/signup', { body: { request: await (await newDevice()).enrollRequest({ device: { name: 'cli' } }), credit_cents: 500, accept_terms: true } }),
    prices: () => call(env, 'GET', '/api/v1/prices'),
    books: () => call(env, 'GET', '/api/v1/books'),
    mcp_registration: () => call(env, 'POST', '/oauth/register', { body: { client_name: 'Agent', redirect_uris: ['https://example.com/cb'] } }),
  };
  for (const [name, run] of Object.entries(calls)) {
    await run(); m.reset();
    const response = await run();
    expect(response.status, name).toBeLessThan(300);
    const got = m.read();
    expect(got.doRequests, `${name}: ${got.ops.join(' ')}`).toBeLessThanOrEqual(FREE_PATHS[name].doRequests);
    expect(got.rowWrites, name).toBeLessThanOrEqual(FREE_PATHS[name].rowWrites);
  }
});

it('serves the generated price list labeled with operator and platform (§4.1.6)', async () => {
  const env = await testEnv();
  const list = (await call(env, 'GET', '/api/v1/prices')).body;
  expect(list).toMatchObject({ operator: 'devicebasedauth.org', platform: 'cloudflare-workers', version: 1, unit: 'microdollars' });
  expect(list.skus.issue).toMatchObject({ price_microdollars: price('issue'), status: 'in effect' });
  expect((await call({ ...env, PRICES_OPERATOR: 'example.org', PRICES_PLATFORM: 'self-hosted' }, 'GET', '/api/v1/prices')).body).toMatchObject({ operator: 'example.org', platform: 'self-hosted' });
});

it('metering any one would cost more than the call itself', () => {
  for (const [name, path] of Object.entries(FREE_PATHS)) if (name !== 'secret_scanning_secret') expect(freeCost(METER_CHARGE), name).toBeGreaterThan(freeCost(path));
});

it('the pricing doc shows each free path at its current cost', () => {
  const doc = readFileSync(new URL('../docs/business/pricing.md', import.meta.url), 'utf8');
  for (const [name, path] of Object.entries(FREE_PATHS)) expect(doc, name).toContain(`| \`${name}\` | ${freeCost(path).toFixed(2)} µ$ |`);
  expect(doc).toContain(`${freeCost(METER_CHARGE).toFixed(2)} µ$`);
});

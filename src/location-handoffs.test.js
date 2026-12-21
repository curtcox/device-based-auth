// A phone's location samples handed to the CLI, sealed to its key (todo/owner_requests.md, ^location-sample-handoff).
import { afterEach, beforeEach, expect, it } from 'vitest';
import { testEnv, call, newDevice, enroll, setFunds, funds, runAlarms } from '../test-utils/env.js';
import { sealingKey, sealTo, openSealed } from '../packages/verify/src/sealed.js';
import { price } from './utils/pricing.js';

const PATH = '/api/v1/location-handoffs';
const realNow = Date.now; let t;
let env; let as; let seal;
async function deviceAs() {
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body;
  return async (method, path) => call(env, method, path, { headers: await device.headers(method, path, credential) });
}
beforeEach(async () => {
  t = Date.UTC(2026, 5, 1, 12); Date.now = () => t;
  env = await testEnv(); await setFunds(env, 'alice', 1_000_000);
  as = await deviceAs(); seal = await sealingKey();
});
afterEach(() => { Date.now = realNow; });
const upload = (token, sealed) => call(env, 'POST', `${PATH}/upload`, { body: { token, sealed } });
const tokenOf = link => link.split('#receive=')[1];

it('carries what the phone sealed to the device that asked, once, and keeps only ciphertext', async () => {
  const before = await funds(env, 'alice');
  const opened = (await as('POST', PATH)).body;
  expect(opened).toMatchObject({ id: expect.stringMatching(/^lho_/), link: expect.stringMatching(/\/tools\/location\.html#receive=lhot_/), max_bytes: 1024 * 1024, cost_microdollars: price('location_handoff') });
  expect(await funds(env, 'alice')).toBe(before - price('location_handoff'));
  expect((await as('GET', `${PATH}/${opened.id}`)).body).toMatchObject({ status: 'waiting', expires_at: opened.expires_at });

  const samples = '{"at":1,"inside":["office"]}\n';
  const sealed = await sealTo(seal.publicJwk, samples);
  expect((await upload(tokenOf(opened.link), sealed)).body).toMatchObject({ id: opened.id, bytes: sealed.length });
  expect((await upload(tokenOf(opened.link), sealed)).body.code).toBe('handoff_used');
  const other = await deviceAs();
  expect((await other('GET', `${PATH}/${opened.id}`)).status).toBe(404);

  const received = (await as('GET', `${PATH}/${opened.id}`)).body;
  expect(received.status).toBe('received');
  expect(await openSealed(seal.privateJwk, received.sealed)).toBe(samples);
  expect((await as('GET', `${PATH}/${opened.id}`)).status).toBe(404);
  expect((await upload(tokenOf(opened.link), sealed)).body.code).toBe('handoff_expired');
});

it('refuses forged, altered, oversized and unsealed uploads, and lapses after a day', async () => {
  const opened = (await as('POST', PATH)).body;
  const token = tokenOf(opened.link);
  const sealed = await sealTo(seal.publicJwk, 'x');
  expect((await upload(`${token.slice(0, -2)}AA`, sealed)).status).toBe(410);
  expect((await upload('lhot_made.up', sealed)).status).toBe(410);
  expect((await upload(token, 'not a jwe')).body.code).toBe('invalid_sealed');
  expect((await upload(token, `${sealed.split('.').slice(0, 3).join('.')}.${'A'.repeat(1024 * 1024)}.${sealed.split('.')[4]}`)).status).toBe(413);
  expect((await call(env, 'POST', PATH)).status).toBe(401);

  t += 86400000 + 1000;
  expect((await upload(token, sealed)).status).toBe(410);
  expect((await as('GET', `${PATH}/${opened.id}`)).status).toBe(404);
  const kept = async () => (await Promise.all([...env.ACCOUNTS.objects.values()].map(async o => [...(await o.storage.list({ prefix: 'lho:' })).keys()]))).flat();
  expect(await kept()).toHaveLength(1);
  await runAlarms(env);
  expect(await kept()).toEqual([]);
});

it('lets one device keep at most three waiting', async () => {
  for (let i = 0; i < 3; i++) expect((await as('POST', PATH)).status).toBe(200);
  expect((await as('POST', PATH)).body.code).toBe('too_many_handoffs');
  expect((await (await deviceAs())('POST', PATH)).status).toBe(200);
});

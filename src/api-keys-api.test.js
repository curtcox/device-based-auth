// API keys without the dashboard (^api-keys-api): scopes, approval, and a secret only the asker can read.
import { beforeEach, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice, setFunds } from '../test-utils/env.js';
import { sealingKey, openSealed } from '../packages/verify/src/sealed.js';

const PATH = '/api/v1/change-requests';
let env;
beforeEach(async () => { env = await testEnv(); await setFunds(env, 'alice', 5_000_000); });
const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
async function deviceWith(actions) {
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions }], name: 'Laptop' })).approve.body;
  return async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path, credential), body });
}
const approve = ({ id, digest }) => owner('POST', `${PATH}/${id}/approve`, { digest });
const keyList = async () => (await owner('GET', '/api/v1/keys')).body.items;

it('makes a key the owner approved, whose secret only the asker collects, once', async () => {
  const as = await deviceWith(['dba:keys:write', 'dba:keys:read', 'dba:credentials:read']);
  expect((await as('POST', '/api/v1/keys', { name: 'CI', scopes: ['credentials:read'] })).body).toMatchObject({ code: 'reverification_required', change_request: { kind: 'key_create' } });
  const seal = await sealingKey();
  const made = (await as('POST', PATH, { kind: 'key_create', params: { name: 'CI', scopes: ['credentials:read'], seal_to: seal.publicJwk } })).body;
  expect(made.summary).toContain('“CI”');
  expect(made.summary).not.toContain('WIDER');
  expect(await keyList()).toHaveLength(0);
  expect((await as('POST', `${PATH}/${made.id}/collect`)).body.code).toBe('nothing_to_collect');

  const approved = (await approve(made)).body;
  expect(approved).toMatchObject({ status: 'applied', result: { name: 'CI', scopes: ['credentials:read'] } });
  // Nobody's view of the change has the secret, sealed or not.
  const seen = (await as('GET', `${PATH}/${made.id}`)).body;
  expect(seen.collect).toBe(`${PATH}/${made.id}/collect`);
  for (const text of [approved, seen, (await owner('GET', PATH)).body].map(v => JSON.stringify(v))) { expect(text).not.toContain('dbak_'); expect(text).not.toContain('sealed'); }

  const other = await deviceWith(['dba:keys:write']);
  expect((await other('POST', `${PATH}/${made.id}/collect`)).status).toBe(404);
  expect((await owner('POST', `${PATH}/${made.id}/collect`)).status).toBe(403);
  const collected = (await as('POST', `${PATH}/${made.id}/collect`)).body;
  const secret = await openSealed(seal.privateJwk, collected.sealed_secret);
  expect((await call(env, 'GET', '/api/v1/credentials', { headers: { Authorization: `ApiKey ${secret}` } })).status).toBe(200);
  await expect(openSealed((await sealingKey()).privateJwk, collected.sealed_secret)).rejects.toThrow();
  expect((await as('POST', `${PATH}/${made.id}/collect`)).body.code).toBe('already_collected');

  // Revoking only narrows access, so it needs no approval.
  expect((await as('GET', '/api/v1/keys')).body.items).toEqual([expect.objectContaining({ id: collected.key_id, name: 'CI' })]);
  expect((await as('DELETE', `/api/v1/keys/${collected.key_id}`)).status).toBe(200);
  expect((await call(env, 'GET', '/api/v1/credentials', { headers: { Authorization: `ApiKey ${secret}` } })).status).toBe(401);
});

it('tells the owner which scopes the asker does not hold itself', async () => {
  const as = await deviceWith(['dba:keys:write', 'dba:credentials:read']);
  const { summary } = (await as('POST', PATH, { kind: 'key_create', params: { name: 'Big', scopes: ['credentials:read', 'credentials:issue'], seal_to: (await sealingKey()).publicJwk } })).body;
  expect(summary).toContain('WIDER than the asker, which does not hold credentials:issue itself');
});

it('never gives keys:write to an API key, and never takes a private key', async () => {
  expect((await owner('POST', '/api/v1/keys', { scopes: ['keys:write'] })).body.code).toBe('invalid_scopes');
  const { secret } = (await owner('POST', '/api/v1/keys', { scopes: ['keys:read', 'credentials:issue'] })).body;
  const asKey = (method, path, body) => call(env, method, path, { headers: { Authorization: `ApiKey ${secret}` }, body });
  expect((await asKey('GET', '/api/v1/keys')).status).toBe(200);
  expect((await asKey('DELETE', '/api/v1/keys/key_x')).status).toBe(403);
  expect((await asKey('POST', '/api/v1/keys', { scopes: ['keys:read'] })).status).toBe(403);
  const params = { name: 'x', scopes: ['keys:read'], seal_to: (await sealingKey()).publicJwk };
  expect((await asKey('POST', PATH, { kind: 'key_create', params })).body.code).toBe('insufficient_scope');
  const as = await deviceWith(['dba:keys:write']);
  const { privateJwk } = await sealingKey();
  const refused = await as('POST', PATH, { kind: 'key_create', params: { ...params, seal_to: privateJwk } });
  expect(refused.body.code).toBe('invalid_change');
  expect(JSON.stringify(refused.body)).not.toContain(privateJwk.d);
  for (const seal_to of [undefined, {}, { ...privateJwk, d: undefined, x: privateJwk.y }]) expect((await as('POST', PATH, { kind: 'key_create', params: { ...params, seal_to } })).body.code).toBe('invalid_change');
  expect((await as('POST', PATH, { kind: 'key_create', params: { ...params, scopes: ['keys:write'] } })).body.code).toBe('invalid_scopes');
});

it('lists and revokes only with the scope for it', async () => {
  const as = await deviceWith(['dba:credentials:read']);
  expect((await as('GET', '/api/v1/keys')).status).toBe(403);
  expect((await as('DELETE', '/api/v1/keys/key_x')).status).toBe(403);
});

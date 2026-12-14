import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice } from '../test-utils/env.js';
import { createProof, decodeJws } from '../packages/verify/src/index.js';

// Audience address lists (done/network_constraints.md §4, ^net-followups): the account owning an
// audience publishes lists other accounts may name, only in grants for that audience.

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

// hashbin.org is a first-party audience owned by the operator account in tests.
const relays = (auth = 'operator', audience = 'hashbin.org') => call(env, 'POST', '/api/v1/address-lists', { auth, body: { name: 'Hashbin relays', cidrs: ['203.0.113.0/24'], audience } });
const grant = (list, actions = ['hashbin:content:write']) => [{ actions, net: { client: { addresses: { lists: [{ id: list.id, uri: list.uri }] } } } }];
const issue = (device, grants, aud = ['hashbin.org']) => call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud, grants } });

describe('audience address lists', () => {
  it('only the audience\'s owner publishes one, shown on the audience and in the signed copy', async () => {
    expect((await relays('bob')).body.code).toBe('not_audience_owner');
    expect((await relays('operator', 'nosuch.example')).status).toBe(404);
    const made = await relays();
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ audience: 'hashbin.org', name: 'Hashbin relays' });
    const { payload } = decodeJws(env.STATUS_BUCKET.objects.get(`v1/addresses/${made.body.id}`).value);
    expect(payload).toMatchObject({ audience: 'hashbin.org', namespace: 'hashbin', cidrs: ['203.0.113.0/24'] });
    const shown = (await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body.address_lists;
    expect(shown).toEqual([{ id: made.body.id, name: 'Hashbin relays', uri: made.body.uri }]);
  });

  it('another account names it only in grants for that audience, and online decisions use it', async () => {
    const list = (await relays()).body;
    const device = await newDevice();
    expect((await issue(device, grant(list, ['cronly:run']), ['hashbin.org', 'cronly.org'])).body.code).toBe('audience_list_scope');
    expect((await issue(device, grant(list, ['hashbin:content:write', 'cronly:run']), ['hashbin.org', 'cronly.org'])).body.code).toBe('audience_list_scope');
    // A hashbin action on a credential not for hashbin.org is refused before lists are looked at.
    expect((await issue(device, grant(list), ['cronly.org'])).body.code).toBe('invalid_grants');
    const ok = await issue(device, grant(list));
    expect(ok.status).toBe(200);

    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const url = 'https://hashbin.org/api/content';
    const { credential } = ok.body;
    const ask = async ip => call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write', context: { network: { ip } } } });
    expect((await ask('203.0.113.9')).body.allow).toBe(true);
    expect((await ask('192.0.2.1')).body.allow).toBe(false);
  });

  it('a plain list of another account stays refused, and a deleted audience list is no longer offered', async () => {
    const device = await newDevice();
    const bobs = (await call(env, 'POST', '/api/v1/address-lists', { auth: 'bob', body: { name: 'Bob', cidrs: ['198.51.100.0/24'] } })).body;
    expect((await issue(device, grant(bobs))).body.code).toBe('unknown_address_list');
    const list = (await relays()).body;
    const gone = await call(env, 'DELETE', `/api/v1/address-lists/${list.id}`, { auth: 'operator' });
    expect(gone.body).toMatchObject({ deleted: true, audience: 'hashbin.org' });
    expect((await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body.address_lists).toEqual([]);
    expect((await issue(device, grant(list))).body.code).toBe('unknown_address_list');
  });
});

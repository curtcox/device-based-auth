import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, worker, ORIGIN } from '../test-utils/env.js';
import { decodeJws, createVerifier, createProof, signHop } from '../packages/verify/src/index.js';
import { USER_SCOPES } from './auth/scopes.js';
import { createServer } from 'node:http';
import { startRelay, peerAddress } from '../packages/cli/relay.js';

// B10 N5 (done/network_constraints.md §6, spec/relays.md): relay credentials and their egress.

let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

const relayGrant = [{ actions: ['dba:relay:forward'], resources: ['hashbin.org'] }];
const issue = async (body, auth = 'alice') => call(env, 'POST', '/api/v1/credentials', { auth, body: { public_jwk: (await newDevice()).publicJwk, aud: ['devicebasedauth.org'], grants: relayGrant, ...body } });

describe('relay credentials (B10 N5)', () => {
  it('carries the owner\'s egress ranges in the device claim', async () => {
    const made = await issue({ device: { name: 'Office gateway' }, relay: { egress: ['198.51.100.0/24', '2001:DB8::/32', '198.51.100.0/24'] } });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(decodeJws(made.body.credential).payload.device).toMatchObject({ name: 'Office gateway', relay: { egress: ['198.51.100.0/24', '2001:db8::/32'] } });
  });

  it('refuses egress without the relay grant, malformed ranges, and too many', async () => {
    expect((await issue({ grants: [{ actions: ['dba:credentials:read'] }], relay: { egress: ['198.51.100.0/24'] } })).body.code).toBe('invalid_relay');
    expect((await issue({ relay: { egress: ['198.51.100.7/24'] } })).body.code).toBe('invalid_relay');
    expect((await issue({ relay: { egress: [] } })).body.code).toBe('invalid_relay');
    expect((await issue({ relay: { egress: Array.from({ length: 17 }, (_, i) => `10.0.${i}.0/24`) } })).body.code).toBe('invalid_relay');
    expect((await issue({ relay: { egress: ['198.51.100.0/24'], extra: 1 } })).body.code).toBe('invalid_relay');
  });

  it('never takes egress from the device\'s own claim', async () => {
    const made = await issue({ device: { name: 'x', relay: { egress: ['0.0.0.0/0'] } } });
    expect(decodeJws(made.body.credential).payload.device.relay).toBeUndefined();
  });

  it('is an API key scope', async () => {
    expect(USER_SCOPES).toContain('relay:forward');
  });
});

describe('route verification (B10 N5)', () => {
  const url = 'https://hashbin.org/api/content';
  async function setup({ egress = ['198.51.100.0/24'], resources = ['hashbin.org'], routeRule = { relays: null, min_hops: 1, max_hops: 2 } } = {}) {
    const relayDevice = await newDevice();
    const made = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: relayDevice.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:relay:forward'], resources }], device: { name: 'Gateway' }, relay: { egress } } })).body;
    const relay = { ...relayDevice, credential: made.credential, payload: decodeJws(made.credential).payload };
    const device = await newDevice();
    const route = { ...routeRule, relays: routeRule.relays ?? [relay.payload.sub] };
    const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], net: { client: { route, addresses: { of: 'origin', cidrs: ['192.0.2.0/24'] } } } }] } })).body;
    expect(issued.credential, JSON.stringify(issued)).toBeTruthy();
    const verifier = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', fetch: (u, init) => worker.fetch(new Request(u, init), env) });
    const send = async ({ peer = '198.51.100.20', prev = '192.0.2.10', hop = {}, withRoute = true, credential = relay.credential } = {}) => {
      const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: issued.credential });
      const signed = await signHop({ privateKey: relay.privateKey, publicJwk: relay.publicJwk, relay: relay.payload.sub, rcid: relay.payload.jti, prev, proof, n: 0, ...hop });
      const headers = { Authorization: `DBA ${issued.credential}`, DPoP: proof, ...(withRoute ? { 'DBA-Route': signed, 'DBA-Route-Credentials': credential } : {}) };
      return verifier.verifyRequest(new Request(url, { method: 'POST', headers }), { action: 'hashbin:content:write', location: { network: { ip: peer } } });
    };
    const online = async ({ peer = '198.51.100.20', withRoute = true } = {}) => {
      const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: issued.credential });
      const hop = await signHop({ privateKey: relay.privateKey, publicJwk: relay.publicJwk, relay: relay.payload.sub, rcid: relay.payload.jti, prev: '192.0.2.10', proof, n: 0 });
      await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
      const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
      return (await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential: issued.credential, proof, request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write', context: { network: { ip: peer } }, ...(withRoute ? { route: { hops: [hop], credentials: [relay.credential] } } : {}) } })).body;
    };
    return { send, relay, online };
  }

  it('allows a request through a listed relay that sent from its egress', async () => {
    const { send } = await setup();
    const ok = await send();
    expect(ok.allow, JSON.stringify(ok.reasons)).toBe(true);
  });

  it('refuses no route, replayed hops sent directly, other origins, wrong order, stale and foreign hops', async () => {
    const { send } = await setup();
    expect((await send({ withRoute: false })).reasons[0]).toContain('route_required');
    expect((await send({ peer: '203.0.113.5' })).reasons[0]).toContain('route_invalid:egress_mismatch');
    expect((await send({ prev: '203.0.113.5' })).reasons[0]).toContain('address_not_allowed');
    expect((await send({ hop: { n: 1 } })).reasons[0]).toContain('route_invalid:hop_order');
    expect((await send({ hop: { now: Math.floor(Date.now() / 1000) - 600 } })).reasons[0]).toContain('route_invalid:hop_stale');
    const other = await newDevice();
    expect((await send({ hop: { privateKey: other.privateKey } })).reasons[0]).toContain('route_invalid:hop_signature');
  });

  it('refuses a relay not allowed for this audience, or not listed by the grant', async () => {
    const elsewhere = await setup({ resources: ['cronly.org'] });
    expect((await elsewhere.send()).reasons[0]).toContain('route_invalid:relay_not_allowed');
    const unlisted = await setup({ routeRule: { relays: ['dev_SOMEOTHERRELAY01'] } });
    expect((await unlisted.send()).reasons[0]).toContain('route_relay_not_allowed');
  });

  it('refuses a revoked relay', async () => {
    const { send, relay } = await setup();
    const revoked = await call(env, 'DELETE', `/api/v1/credentials/${relay.payload.cid}`, { auth: 'alice' });
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    expect((await send()).reasons[0]).toContain('route_invalid:relay_credential_invalid');
  });

  it('checks the same hops online, with relay revocation from the account', async () => {
    const { online, relay } = await setup();
    const ok = await online();
    expect(ok.allow, JSON.stringify(ok)).toBe(true);
    expect((await online({ withRoute: false })).per_grant_reasons[0]).toContain('route_required');
    expect((await online({ peer: '203.0.113.5' })).per_grant_reasons[0]).toContain('route_invalid:egress_mismatch');
    await call(env, 'DELETE', `/api/v1/credentials/${relay.payload.cid}`, { auth: 'alice' });
    expect((await online()).per_grant_reasons[0]).toContain('route_invalid:relay_revoked');
  });

  it('refuses a relay of another account', async () => {
    const { send } = await setup();
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1_000_000 } });
    const bobsRelay = await newDevice();
    const made = (await call(env, 'POST', '/api/v1/credentials', { auth: 'bob', body: { public_jwk: bobsRelay.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:relay:forward'] }], relay: { egress: ['198.51.100.0/24'] } } })).body;
    const bob = decodeJws(made.credential).payload;
    const result = await send({ hop: { privateKey: bobsRelay.privateKey, publicJwk: bobsRelay.publicJwk, relay: bob.sub, rcid: bob.jti }, credential: made.credential });
    expect(result.reasons[0]).toContain('route_invalid:relay_other_account');
  });

  it('end to end: a device sends through `dba relay` to a site whose verifier sees only the relay', async () => {
    const relayDevice = await newDevice();
    const made = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: relayDevice.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:relay:forward'], resources: ['hashbin.org'] }], relay: { egress: ['127.0.0.0/8'] } } })).body;
    const relayId = decodeJws(made.credential).payload.sub;
    const device = await newDevice();
    const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], net: { client: { route: { relays: [relayId] } } } }] } })).body;
    const verifier = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', fetch: (u, init) => worker.fetch(new Request(u, init), env) });
    // The site: rebuilds the request under its public URL and decides with the socket's address.
    const site = createServer(async (req, res) => {
      const headers = new Headers(); for (const [k, v] of Object.entries(req.headers)) headers.set(k, v);
      const decision = await verifier.verifyRequest(new Request(url, { method: req.method, headers }), { action: 'hashbin:content:write', location: { network: { ip: peerAddress(req.socket) } } });
      res.writeHead(decision.allow ? 200 : 403, { 'Content-Type': 'application/json' }).end(JSON.stringify(decision.reasons));
    });
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    const siteUrl = `http://127.0.0.1:${site.address().port}`;
    const relay = await startRelay({ device: { key: relayDevice, credential: made.credential }, upstream: siteUrl });
    try {
      const headers = async () => ({ Authorization: `DBA ${issued.credential}`, DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: issued.credential }) });
      const through = await fetch(`${relay.url}/api/content`, { method: 'POST', headers: await headers() });
      expect(through.status, await through.clone().text()).toBe(200);
      // Sent directly, without hops, the route is missing.
      const direct = await fetch(`${siteUrl}/api/content`, { method: 'POST', headers: await headers() });
      expect(direct.status).toBe(403);
      expect(JSON.stringify(await direct.json())).toContain('route_required');
    } finally { relay.server.close(); site.close(); }
  });
});

describe('audience server keys (B10 N7)', () => {
  it('registers, publishes and removes server keys', async () => {
    const { generateKeyPair, exportPublicJwk } = await import('../packages/verify/src/index.js');
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
    const jwk = { ...await exportPublicJwk((await generateKeyPair(false)).publicKey), kid: 'srv-1' };
    const set = await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { server_keys: [jwk] } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    expect((await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body.server_keys).toEqual([jwk]);
    expect((await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { server_keys: [{ ...jwk, d: 'secret' }] } })).body.server_keys?.[0]?.d).toBeUndefined();
    expect((await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { server_keys: [{ ...jwk, kid: '' }] } })).body.code).toBe('invalid_server_keys');
    expect((await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { server_keys: null } })).body.server_keys).toBeNull();
  });
});


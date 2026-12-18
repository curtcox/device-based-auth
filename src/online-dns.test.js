import { it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, worker, ORIGIN } from '../test-utils/env.js';
import { createProof } from '../packages/verify/src/index.js';

// B10 gap closed 2026-12-13: online decisions resolve net.client.addresses.dns names (DoH), only
// for grants that fail on the address alone, through one per-isolate TTL cache.

let env; let queries; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv(); queries = [];
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  const zone = { 'vpn.example.com': { A: ['203.0.113.9'], AAAA: ['2001:db8::9'], ad: true }, 'plain.example.com': { A: ['198.51.100.4'], AAAA: [], ad: false } };
  env.DNS_FETCH = async url => {
    const u = new URL(url); const name = u.searchParams.get('name'); const type = u.searchParams.get('type');
    queries.push(`${name} ${type}`);
    const z = zone[name];
    if (!z) return Response.json({ Status: 3, AD: false });
    return Response.json({ Status: 0, AD: z.ad, Answer: z[type].map(data => ({ type: type === 'A' ? 1 : 28, data, TTL: 60 })) });
  };
});
afterEach(() => { Date.now = realNow; });

async function asker(addresses) {
  const device = await newDevice();
  const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], net: { client: { addresses } } }] } })).body;
  expect(issued.credential, JSON.stringify(issued)).toBeTruthy();
  const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
  const url = 'https://hashbin.org/api/content';
  return async ip => (await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential: issued.credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: issued.credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write', context: { network: { ip } } } })).body;
}

it('allows the addresses a DNS name resolves to, online, and caches the answer', async () => {
  const ask = await asker({ cidrs: ['192.0.2.0/24'], dns: { names: ['vpn.example.com'] } });
  expect((await ask('192.0.2.5')).allow).toBe(true);
  expect(queries).toEqual([]);
  expect((await ask('203.0.113.9')).allow).toBe(true);
  expect((await ask('2001:db8::9')).allow).toBe(true);
  expect(queries).toHaveLength(2);
  const denied = await ask('198.51.100.1');
  expect(denied.allow).toBe(false);
  expect(denied.per_grant_reasons[0]).toEqual(['address_not_allowed']);
});

it('needs DNSSEC when the grant says so, and denies names that do not resolve', async () => {
  const ask = await asker({ dns: { names: ['plain.example.com', 'missing.example.com'], dnssec: true } });
  const denied = await ask('198.51.100.4');
  expect(denied.allow).toBe(false);
  expect(denied.per_grant_reasons[0]).toContain('dns_unvalidated:plain.example.com');
  const loose = await asker({ dns: { names: ['plain.example.com'] } });
  expect((await loose('198.51.100.4')).allow).toBe(true);
});

it('lets a dba:* grant use DNS names on devicebasedauth.org\'s own API (B10 N8)', async () => {
  const device = await newDevice();
  const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'], net: { client: { addresses: { dns: { names: ['vpn.example.com'] } } } } }] } })).body;
  expect(issued.credential, JSON.stringify(issued)).toBeTruthy();
  const list = async ip => {
    const request = new Request(`${ORIGIN}/api/v1/credentials`, { headers: { ...await device.headers('GET', '/api/v1/credentials', issued.credential), 'CF-Connecting-IP': ip } });
    // As on Cloudflare: request.cf is present, so CF-Connecting-IP is the client's address.
    Object.defineProperty(request, 'cf', { value: { country: 'US' } });
    return worker.fetch(request, env);
  };
  expect((await list('203.0.113.9')).status).toBe(200);
  expect((await list('198.51.100.1')).status).toBe(403);
});

it('times a round trip for a dba:* latency grant on devicebasedauth.org\'s own API (B10 N8)', async () => {
  const device = await newDevice();
  const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'], net: { client: { latency: { max_rtt_ms: 2000 } } } }] } })).body;
  const list = async nonce => worker.fetch(new Request(`${ORIGIN}/api/v1/credentials`, { headers: await device.headers('GET', '/api/v1/credentials', issued.credential, nonce) }), env);
  // The account's object may first ask for its own epoch nonce (D15); answer that like any client.
  let first = await list();
  if (first.status === 401 && (await first.clone().json()).dpop_nonce?.startsWith('dpn_')) first = await list(first.headers.get('DPoP-Nonce'));
  expect(first.status).toBe(401);
  const challenge = await first.json();
  expect(challenge).toMatchObject({ code: 'use_dpop_nonce', rtt: { samples_left: 1 } });
  expect(first.headers.get('DPoP-Nonce')).toBe(challenge.dpop_nonce);
  expect((await list(challenge.dpop_nonce)).status).toBe(200);
  // Too slow: the retry comes 3 s after the challenge.
  const again = await (await list()).json();
  t += 3000;
  const slow = await list(again.dpop_nonce);
  expect(slow.status).toBe(403);
});


it('net-test reports the address, a timed round trip and each grant against them (B10 N9)', async () => {
  const device = await newDevice();
  const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [
    { actions: ['hashbin:content:write'], resources: ['*'] },
    { actions: ['hashbin:content:write'], net: { client: { addresses: { dns: { names: ['vpn.example.com'] } }, latency: { max_rtt_ms: 50 } } } }
  ] } })).body;
  expect(issued.credential, JSON.stringify(issued)).toBeTruthy();
  const test = async (ip, nonce) => {
    const request = new Request(`${ORIGIN}/api/v1/net-test?samples=1`, { headers: { ...await device.headers('GET', '/api/v1/net-test?samples=1', issued.credential, nonce), 'CF-Connecting-IP': ip } });
    Object.defineProperty(request, 'cf', { value: { country: 'US', regionCode: 'MO', latitude: '38.63', longitude: '-90.2' } });
    const response = await worker.fetch(request, env);
    return response.json();
  };
  let first = await test('203.0.113.9');
  if (first.dpop_nonce?.startsWith('dpn_')) first = await test('203.0.113.9', first.dpop_nonce);
  expect(first).toMatchObject({ code: 'use_dpop_nonce', rtt: { samples_left: 1 } });
  t += 20;
  expect(await test('203.0.113.9', first.dpop_nonce)).toMatchObject({ address: '203.0.113.9', network: { country: 'US', region: 'US-MO', lat: 38.63, lon: -90.2 }, rtt_ms: 20, samples: 1, grants: [{ index: 0, net: false, ok: true }, { index: 1, net: true, ok: true, reasons: [] }] });
  const again = await test('198.51.100.1');
  t += 80;
  expect((await test('198.51.100.1', again.dpop_nonce)).grants[1]).toMatchObject({ ok: false, reasons: ['address_not_allowed', 'rtt_exceeded'] });
});

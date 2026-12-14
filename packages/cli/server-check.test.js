import { it, expect, describe, afterEach } from 'vitest';
import { createServer } from 'node:http';
import { startRelay } from './relay.js';
import { generateKeyPair, exportPublicJwk, signJws, rttEcho, decodeJws, jwkThumbprint } from '@devicebasedauth/verify';
import { serverCheck, curlResolve } from './server-check.js';

// net.server in the CLI (B10 N7): addresses pin curl, latency needs a signed echo, routes need a relay (done/server_routes.md).

async function cred(grants, aud) {
  const pair = await generateKeyPair(false);
  return signJws({ typ: 'dba-device+jwt' }, { aud: aud ?? ['hashbin.org'], grants }, pair.privateKey);
}
const url = 'https://hashbin.org/api/content';
const action = ['hashbin:content:write'];

async function site({ delay = 0, keyFor = null } = {}) {
  const pair = await generateKeyPair(false);
  const jwk = { ...await exportPublicJwk(pair.publicKey), kid: 'srv-1' };
  let t = 0;
  const io = {
    lookup: async () => ['203.0.113.5', '198.51.100.7'],
    audience: async () => ({ name: 'hashbin.org', namespace: 'hashbin', server_keys: [jwk] }),
    now: () => Math.floor(Date.now() / 1000), clock: () => t,
    fetch: async (u, init) => {
      t += delay;
      const request = new Request(u, init);
      return new Response(null, { headers: await rttEcho(request, { privateKey: keyFor ?? pair.privateKey, kid: 'srv-1' }) });
    }
  };
  return io;
}

it('asks nothing when some grant has no server rule', async () => {
  const c = await cred([{ actions: action }, { actions: action, net: { server: { route: { relays: ['dev_RELAY00001'] } } } }]);
  expect(await serverCheck({ credential: c, url, canPin: true }, await site())).toEqual({ pin: null, via: null });
});

it('pins curl to a resolved address the rule allows, and refuses where it cannot pin', async () => {
  const c = await cred([{ actions: action, net: { server: { addresses: { cidrs: ['198.51.100.0/24'] } } } }]);
  expect(await serverCheck({ credential: c, url, canPin: true }, await site())).toEqual({ pin: '198.51.100.7', via: null });
  await expect(serverCheck({ credential: c, url, canPin: false }, await site())).rejects.toThrow(/cannot make the program/);
  const none = await cred([{ actions: action, net: { server: { addresses: { cidrs: ['192.0.2.0/24'] } } } }]);
  await expect(serverCheck({ credential: none, url, canPin: true }, await site())).rejects.toThrow(/address_not_allowed/);
  expect(curlResolve(url, '2001:db8::1')).toEqual(['--resolve', 'hashbin.org:443:[2001:db8::1]']);
});

it('times a round trip the site signs with its server key', async () => {
  const c = await cred([{ actions: action, net: { server: { latency: { max_rtt_ms: 50 } } } }]);
  expect(await serverCheck({ credential: c, url, canPin: false }, await site({ delay: 20 }))).toEqual({ pin: null, via: null });
  await expect(serverCheck({ credential: c, url, canPin: false }, await site({ delay: 80 }))).rejects.toThrow(/rtt_exceeded/);
  const forger = await generateKeyPair(false);
  await expect(serverCheck({ credential: c, url, canPin: false }, await site({ keyFor: forger.privateKey }))).rejects.toThrow(/rtt_required/);
});

it('refuses server routes without a relay, and a relay without a route rule', async () => {
  const c = await cred([{ actions: action, net: { server: { route: { relays: ['dev_RELAY00001'] } } } }]);
  await expect(serverCheck({ credential: c, url, canPin: true }, await site())).rejects.toThrow(/server_route_unsupported/);
  const plain = await cred([{ actions: action, net: { server: { latency: { max_rtt_ms: 50 } } } }]);
  await expect(serverCheck({ credential: plain, url, canPin: true, relay: 'http://127.0.0.1:9' }, await site())).rejects.toThrow(/only for credentials/);
});

// done/server_routes.md: a real inline relay in front of a local site.
describe('server routes through a relay', () => {
  const servers = [];
  afterEach(() => { for (const s of servers.splice(0)) s.close(); });
  async function relayDevice(sub, acct = 'acct_me') {
    const pair = await generateKeyPair(false);
    const publicJwk = await exportPublicJwk(pair.publicKey);
    const payload = { sub, acct, jti: `crd_${sub}.1`, cnf: { jkt: await jwkThumbprint(publicJwk) }, grants: [{ actions: ['dba:relay:forward'] }], device: { relay: { egress: ['127.0.0.0/8'] } } };
    return { key: { privateKey: pair.privateKey, publicJwk }, credential: await signJws({ typ: 'dba-device+jwt' }, payload, pair.privateKey) };
  }
  async function setup({ acct = 'acct_me', rule } = {}) {
    const site = createServer((req, res) => res.writeHead(200).end()); servers.push(site);
    await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
    const target = `http://127.0.0.1:${site.address().port}/api/content`;
    const relay = await startRelay({ device: await relayDevice('dev_RELAY00001', acct), upstream: `http://127.0.0.1:${site.address().port}` }); servers.push(relay.server);
    const device = await generateKeyPair(false);
    const credential = await signJws({ typ: 'dba-device+jwt' }, { acct: 'acct_me', aud: ['127.0.0.1'], grants: [{ actions: action, net: { server: rule ?? { route: { relays: ['dev_RELAY00001'] }, addresses: { cidrs: ['127.0.0.0/8'] } } } }] }, device.privateKey);
    const io = { lookup: async () => [], fetch: (...a) => fetch(...a), audience: async () => ({ name: '127.0.0.1', namespace: 'hashbin' }), verifyRelay: async jws => decodeJws(jws).payload, now: () => Math.floor(Date.now() / 1000), clock: () => performance.now() };
    return { target, relay, credential, io };
  }

  it('passes through a listed relay that reached an allowed address, and sends there', async () => {
    const { target, relay, credential, io } = await setup();
    expect(await serverCheck({ credential, url: `${target}?q=1`, canPin: true, relay: relay.url }, io)).toEqual({ pin: null, via: `${relay.url}/api/content?q=1` });
  });

  it('refuses an unlisted relay, a relay of another account, an upstream outside the addresses and a direct site', async () => {
    let s = await setup({ rule: { route: { relays: ['dev_OTHER00001'] } } });
    await expect(serverCheck({ credential: s.credential, url: s.target, canPin: true, relay: s.relay.url }, s.io)).rejects.toThrow(/route_relay_not_allowed/);
    s = await setup({ acct: 'acct_other' });
    await expect(serverCheck({ credential: s.credential, url: s.target, canPin: true, relay: s.relay.url }, s.io)).rejects.toThrow(/relay_other_account/);
    s = await setup({ rule: { route: { relays: ['dev_RELAY00001'] }, addresses: { cidrs: ['192.0.2.0/24'] } } });
    await expect(serverCheck({ credential: s.credential, url: s.target, canPin: true, relay: s.relay.url }, s.io)).rejects.toThrow(/address_not_allowed/);
    s = await setup();
    const direct = new URL(s.target).origin;
    await expect(serverCheck({ credential: s.credential, url: s.target, canPin: true, relay: direct }, s.io)).rejects.toThrow(/server_route_missing/);
  });
});

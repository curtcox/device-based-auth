import { it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk, signJws, rttEcho } from '@devicebasedauth/verify';
import { serverCheck, curlResolve } from './server-check.js';

// net.server in the CLI (B10 N7): addresses pin curl, latency needs a signed echo, routes refuse.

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
  expect(await serverCheck({ credential: c, url, canPin: true }, await site())).toEqual({ pin: null });
});

it('pins curl to a resolved address the rule allows, and refuses where it cannot pin', async () => {
  const c = await cred([{ actions: action, net: { server: { addresses: { cidrs: ['198.51.100.0/24'] } } } }]);
  expect(await serverCheck({ credential: c, url, canPin: true }, await site())).toEqual({ pin: '198.51.100.7' });
  await expect(serverCheck({ credential: c, url, canPin: false }, await site())).rejects.toThrow(/cannot make the program/);
  const none = await cred([{ actions: action, net: { server: { addresses: { cidrs: ['192.0.2.0/24'] } } } }]);
  await expect(serverCheck({ credential: none, url, canPin: true }, await site())).rejects.toThrow(/address_not_allowed/);
  expect(curlResolve(url, '2001:db8::1')).toEqual(['--resolve', 'hashbin.org:443:[2001:db8::1]']);
});

it('times a round trip the site signs with its server key', async () => {
  const c = await cred([{ actions: action, net: { server: { latency: { max_rtt_ms: 50 } } } }]);
  expect(await serverCheck({ credential: c, url, canPin: false }, await site({ delay: 20 }))).toEqual({ pin: null });
  await expect(serverCheck({ credential: c, url, canPin: false }, await site({ delay: 80 }))).rejects.toThrow(/rtt_exceeded/);
  const forger = await generateKeyPair(false);
  await expect(serverCheck({ credential: c, url, canPin: false }, await site({ keyFor: forger.privateKey }))).rejects.toThrow(/rtt_required/);
});

it('refuses server routes, which no CLI command enforces yet', async () => {
  const c = await cred([{ actions: action, net: { server: { route: { relays: ['dev_RELAY00001'] } } } }]);
  await expect(serverCheck({ credential: c, url, canPin: true }, await site())).rejects.toThrow(/server_route_unsupported/);
});

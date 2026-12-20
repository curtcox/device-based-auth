import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async profile => profile.device }));
const { peerCommand } = await import('./commands/peer.js');
const { credentialDeviceKeyId, decodeJws } = await import('@devicebasedauth/verify');
const { testEnv, enroll, newDevice, setFunds, worker, ORIGIN } = await import('../../test-utils/env.js');

// `dba peer` (spec/peers.md): two devices of two accounts over a real local port.
let env; let printed; let portal; let laptop;
beforeEach(async () => {
  printed = []; held.device = null;
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv();
  const profileOf = async (owner, actions) => {
    await setFunds(env, owner, 1_000_000);
    const key = await newDevice();
    const { credential } = (await enroll(env, owner, key, { grants: [{ actions }] })).approve.body;
    return { origin: ORIGIN, device: { key, credential }, name: `device:${credentialDeviceKeyId(decodeJws(credential).payload)}` };
  };
  portal = await profileOf('alice', ['hashbin:balance:read']); laptop = await profileOf('bob', ['hashbin:content:write']);
});
afterEach(() => vi.restoreAllMocks());
const issuer = (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} });

/** Run a listener once and connect to it; both exit statuses. */
async function meet(listenOptions, connectOptions, from = laptop) {
  let listening; const ready = new Promise(resolve => { listening = resolve; });
  const listener = peerCommand(portal, { positionals: ['listen'], options: { once: true, ...listenOptions } }, { fetch: issuer, onListening: listening });
  const connected = await peerCommand(from, { positionals: ['connect', await Promise.race([ready, listener])], options: connectOptions }, { fetch: issuer });
  return { connected, listener };
}

it('introduces two devices to each other', async () => {
  const { connected, listener } = await meet({ action: 'hashbin:content:write' }, { peer: portal.name });
  expect([connected, await listener]).toEqual([0, 0]);
  expect(printed.join('')).toContain(`Accepted ${portal.name.slice(7)} (account alice): ok`);
  expect(printed.join('')).toContain(`Accepted ${laptop.name.slice(7)} (account bob): ok`);
});

it('refuses a device that may not do it, and exits 1 on both sides', async () => {
  const { connected, listener } = await meet({ action: 'hashbin:balance:read', json: true }, { peer: portal.name, json: true });
  expect([connected, await listener]).toEqual([1, 1]);
  expect(printed.map(line => JSON.parse(line)).map(r => [r.allow, r.code])).toEqual([[true, 'ok'], [false, 'forbidden']]);
});

it('stops before identifying itself to the wrong device', async () => {
  const { connected, listener } = await meet({ action: 'hashbin:content:write' }, { peer: `device:dk_${'A'.repeat(43)}` });
  expect(connected).toBe(1);
  expect(printed.join('')).toMatch(/^Refused: wrong_peer/);
  expect(printed).toHaveLength(1); // the listener never learned who called
  listener.catch(() => {});
});

it('needs to know what to expect', async () => {
  for (const options of [{}, { peer: 'hashbin.org' }, { action: 'hashbin:*' }]) await expect(peerCommand(laptop, { positionals: ['connect', 'http://127.0.0.1:1/'], options }, { fetch: issuer })).rejects.toThrow(/Usage/);
  await expect(peerCommand(laptop, { positionals: ['connect'], options: {} })).rejects.toThrow(/Usage/);
});

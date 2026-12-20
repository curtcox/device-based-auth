import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async profile => profile.device }));
const { EventEmitter } = await import('node:events');
const { peerCommand } = await import('./commands/peer.js');
const { messageCommand } = await import('./commands/message.js');
const { advertise, browse, decodePacket, encodePacket } = await import('./commands/mdns.js');
const { qrText } = await import('./commands/local-qr.js');
const { qrEncode } = await import('@devicebasedauth/verify');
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

/** Two ends of a camera and a screen: what one shows, the other scans. */
function screens() {
  const pipe = () => { const items = []; let wake = () => {}; return { show: frames => { items.push(...frames); wake(); }, lines: (async function* () { for (;;) { while (items.length) yield items.shift(); await new Promise(resolve => { wake = resolve; }); } })() }; };
  const [a, b] = [pipe(), pipe()];
  return [{ show: a.show, lines: b.lines }, { show: b.show, lines: a.lines }];
}

/** A radio with a central (noble) and a peripheral (bleno) in range of each other. */
function radios(mtu = 60) {
  const bleno = Object.assign(new EventEmitter(), { state: 'poweredOn', stopped: false, Characteristic: class { constructor(o) { Object.assign(this, o); } }, PrimaryService: class { constructor(o) { Object.assign(this, o); } },
    async startAdvertisingAsync() {}, async stopAdvertisingAsync() { this.stopped = true; }, async setServicesAsync([service]) { this.service = service; noble.emit('offered'); } });
  const noble = Object.assign(new EventEmitter(), { state: 'poweredOn', async stopScanningAsync() {}, async startScanningAsync() {
    const found = () => {
      const [inbox, outbox] = bleno.service.characteristics; const from = Object.assign(new EventEmitter(), { uuid: outbox.uuid, async subscribeAsync() { outbox.onSubscribe('h', mtu - 3, data => { setImmediate(() => { from.emit('data', data); outbox.onNotify(); }); }); } });
      noble.emit('discover', { mtu, async connectAsync() {}, async disconnectAsync() {}, async discoverSomeServicesAndCharacteristicsAsync() { return { characteristics: [from, { uuid: inbox.uuid, writeAsync: data => new Promise(resolve => { expect(data.length).toBeLessThanOrEqual(mtu - 3); inbox.onWriteRequest('h', data, 0, false, resolve); }) }] }; } });
    };
    if (bleno.service) setImmediate(found); else this.once('offered', () => setImmediate(found));
  } });
  return { bleno, noble };
}
const signed = async (from, to, act = 'hashbin:content:write') => { const before = printed.length; await messageCommand(from, { positionals: ['sign'], options: { act, to, body: undefined } }); return printed.splice(before).join(''); };

it('shakes hands by QR code, and takes a message that way', async () => {
  const [one, two] = screens();
  const both = await Promise.all([peerCommand(portal, { positionals: ['listen'], options: { qr: true, action: 'hashbin:content:write' } }, { fetch: issuer, ...one }), peerCommand(laptop, { positionals: ['connect'], options: { qr: true, peer: portal.name } }, { fetch: issuer, ...two })]);
  expect(both).toEqual([0, 0]);
  expect(printed.join('')).toContain(`Accepted ${laptop.name.slice(7)} (account bob): ok`);
  const { qrFrames } = await import('@devicebasedauth/verify'); const pair = JSON.parse(await signed(laptop, portal.name));
  const scan = async function* () { yield 'https://example.com'; yield* await qrFrames({ message: pair }); };
  expect(await peerCommand(portal, { positionals: ['listen'], options: { qr: true, action: 'hashbin:content:write' } }, { fetch: issuer, lines: scan() })).toBe(0);
  expect(printed.join('')).toContain('It asks: hashbin:content:write');
  await expect(peerCommand(portal, { positionals: ['listen'], options: { qr: true, action: 'hashbin:content:write' } }, { fetch: issuer, lines: (async function* () {})() })).rejects.toThrow(/scanner stopped/);
});

it('draws a code a camera can read', () => {
  const { size, modules } = qrEncode('dba1:x'); const rows = qrText('dba1:x').split('\n').map(line => line.slice(9, -4));
  const at = (x, y) => { const c = rows[(y + 4) >> 1][x + 4]; return c === '█' || c === ((y + 4) % 2 ? '▄' : '▀'); };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) expect(at(x, y)).toBe(modules[y][x]);
  expect(rows.slice(0, 2).join('').trim()).toBe(''); // the quiet zone
});

it('shakes hands and takes a message over Bluetooth', async () => {
  for (const peer of [portal.name, `device:dk_${'A'.repeat(43)}`]) {
    const { bleno, noble } = radios(); const ok = peer === portal.name; printed.length = 0;
    const listener = peerCommand(portal, { positionals: ['listen'], options: { ble: true, action: 'hashbin:content:write' } }, { fetch: issuer, ble: bleno });
    expect(await peerCommand(laptop, { positionals: ['connect'], options: { ble: true, peer } }, { fetch: issuer, ble: noble })).toBe(ok ? 0 : 1);
    if (ok) { expect(await listener).toBe(0); expect(bleno.stopped).toBe(true); } else { expect(printed.join('')).toMatch(/^Refused: wrong_peer/); listener.catch(() => {}); }
  }
  const { bleno, noble } = radios(23); const pair = await signed(laptop, portal.name);
  const listener = peerCommand(portal, { positionals: ['listen'], options: { ble: true, action: 'hashbin:balance:read' } }, { fetch: issuer, ble: bleno });
  expect(await messageCommand(laptop, { positionals: ['send'], options: { ble: true } }, { readStdin: async () => pair, ble: noble })).toBe(1);
  expect(await listener).toBe(1); expect(printed.join('')).toContain('Refused: unexpected_action');
});

it('finds a listener on the local network', async () => {
  // Real sockets on the loopback address alone: nothing is sent to the network the tests run on.
  let found; const at = new Promise(resolve => { found = resolve; });
  const announced = { group: null, mdnsPort: 0, address: '127.0.0.1', onReady: port => found(port) };
  const listener = peerCommand(portal, { positionals: ['listen'], options: { lan: true, host: '127.0.0.1', once: true, action: 'hashbin:content:write' } }, { fetch: issuer, mdns: announced });
  const mdns = { wait: 300, group: '127.0.0.1', mdnsPort: await at };
  await expect(peerCommand(laptop, { positionals: ['connect'], options: { lan: true, peer: `device:dk_${'A'.repeat(43)}` } }, { fetch: issuer, mdns })).rejects.toThrow(/not listening/);
  expect(await peerCommand(laptop, { positionals: ['connect'], options: { lan: true, peer: portal.name } }, { fetch: issuer, mdns })).toBe(0);
  expect(await listener).toBe(0);
  await expect(peerCommand(laptop, { positionals: ['connect'], options: { lan: true, peer: portal.name } }, { fetch: issuer, mdns })).rejects.toThrow(/not listening/); // it stopped announcing
});

it('takes a message for this device over HTTP, once, and from the devices it expects', async () => {
  const heard = [];
  for (const [options, forWhom, code] of [[{ action: 'hashbin:content:write' }, portal.name, 'ok'], [{ peer: `device:dk_${'A'.repeat(43)}` }, portal.name, 'wrong_peer'], [{ action: 'hashbin:content:write' }, laptop.name, 'wrong_addressee']]) {
    let listening; const ready = new Promise(resolve => { listening = resolve; });
    const listener = peerCommand(portal, { positionals: ['listen'], options: { json: true, once: true, ...options } }, { fetch: issuer, onListening: listening });
    const pair = await signed(laptop, forWhom);
    heard.push([await messageCommand(laptop, { positionals: ['send', await ready], options: {} }, { readStdin: async () => pair }), await listener, code]);
    expect(printed.map(l => { try { return JSON.parse(l).code; } catch { return null; } })).toContain(code);
  }
  expect(heard.map(h => h.slice(0, 2))).toEqual([[0, 0], [1, 1], [1, 1]]);
  for (const positionals of [['send'], ['send', 'a', 'b', 'http://127.0.0.1:1/']]) await expect(messageCommand(laptop, { positionals, options: {} }, { readStdin: async () => '' })).rejects.toThrow(/Usage/);
});

it('reads discovery packets safely', async () => {
  const name = '_dba-peer._tcp.local'; const packet = encodePacket({ id: 5, questions: [{ name, type: 12 }] });
  expect(decodePacket(packet)).toMatchObject({ id: 5, response: false, questions: [{ name, type: 12 }] });
  const loop = Buffer.from(packet); loop[12] = 0xc0; loop[13] = 12; // a name that points at itself
  expect(() => decodePacket(loop)).toThrow(/Malformed/);
  for (let i = 0; i < packet.length; i++) expect(() => decodePacket(packet.subarray(0, i))).toThrow(RangeError);
  const failed = await new Promise(resolve => { advertise({ port: 1, device: `dk_${'A'.repeat(43)}`, group: 'not-an-address', mdnsPort: 0, onError: resolve }); });
  expect(failed).toBeInstanceOf(Error);
  expect(await browse({ wait: 30, group: '127.0.0.1', mdnsPort: 9 }).catch(() => [])).toEqual([]);
});

it('takes one channel at a time', async () => {
  for (const options of [{ lan: true, qr: true }, { qr: true, ble: true }]) await expect(peerCommand(laptop, { positionals: ['connect'], options: { action: 'hashbin:content:write', ...options } })).rejects.toThrow(/Usage/);
  await expect(peerCommand(laptop, { positionals: ['connect', 'http://127.0.0.1:1/'], options: { lan: true, action: 'hashbin:content:write' } })).rejects.toThrow(/Usage/);
});

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BLE, LOCAL_MAX_LENGTH, bleChunks, crc16, createBleReader, createQrReader, qrFrames } from './local.js';
import { b64u, unb64u } from './jose.js';

const value = { answer: { credential: 'x'.repeat(1500), proof: 'é “quoted” 🙂 and  spaces ' } };
const readAll = async (reader, frames) => { let last; for (const f of frames) last = await reader.add(f); return last; };

describe('QR frames', () => {
  it('come back together in any order, scanned any number of times', async () => {
    const frames = await qrFrames(value, { size: 200 }); expect(frames.length).toBeGreaterThan(5);
    expect(frames.every(f => /^[\x20-\x7e]+$/.test(f) && f.length <= 220)).toBe(true);
    const reader = createQrReader(); const shuffled = [...frames].reverse();
    expect(await reader.add(shuffled[0])).toEqual({ have: 1, of: frames.length });
    expect(await reader.add(shuffled[0])).toEqual({ have: 1, of: frames.length });
    expect((await readAll(reader, shuffled.slice(1))).value).toEqual(value);
    expect((await createQrReader().add((await qrFrames({ a: 1 }))[0] + '\r\n')).value).toEqual({ a: 1 });
  });

  it('keep a space at either end of a part', async () => {
    for (const size of [1, 2, 3, 5]) expect((await readAll(createQrReader(), await qrFrames(' a  b ', { size }))).value).toBe(' a  b ');
  });

  it('refuse other codes, parts of different sets and altered parts', async () => {
    const reader = createQrReader();
    for (const text of ['', 'https://example.com', 'dba1:AAAAAAAA:3/2:x', 'dba1:AAAAAAAA:0/2:x', 'dba1:short:1/1:x', null]) expect(await reader.add(text)).toBeNull();
    const [one, two] = [await qrFrames({ n: 1, s: 'abcdefgh' }, { size: 12 }), await qrFrames({ n: 2, s: 'abcdefgh' }, { size: 12 })];
    await reader.add(one[0]); expect(await reader.add(two[1])).toEqual({ have: 1, of: 2 }); // starts over
    expect((await reader.add(two[0])).value).toEqual({ n: 2, s: 'abcdefgh' });
    await reader.add(one[0]); await expect(reader.add(one[1].replace('efgh', 'EFGH'))).rejects.toMatchObject({ code: 'invalid_frame' });
    expect((await readAll(reader, one)).value).toEqual({ n: 1, s: 'abcdefgh' }); // and the reader can go on
  });

  it('have limits', async () => {
    await expect(qrFrames('x'.repeat(LOCAL_MAX_LENGTH))).rejects.toMatchObject({ code: 'invalid_frame' });
    await expect(qrFrames('x'.repeat(5000), { size: 10 })).rejects.toThrow(/the most is 99/);
  });
});

describe('Bluetooth chunks', () => {
  it('come back together in any order at any MTU', () => {
    expect(crc16(new TextEncoder().encode('123456789'))).toBe(0x29b1); // the published check value
    for (const mtu of [23, 185, 517]) {
      const chunks = bleChunks(value, { mtu, seq: 7 }); expect(chunks.every(c => c.length <= mtu - 3)).toBe(true);
      const reader = createBleReader(); const order = [...chunks].reverse(); const last = order.pop();
      for (const c of order) { expect(reader.add(c)).toBeUndefined(); expect(reader.add(c)).toBeUndefined(); }
      expect(reader.add(last)).toEqual(value);
    }
  });

  it('refuse damage, nonsense and endless messages', () => {
    const reader = createBleReader(); const [only] = bleChunks({ a: 1 }, { mtu: 100 }); const bad = only.slice(); bad[8] ^= 1;
    expect(() => reader.add(bad)).toThrow(/damaged/); expect(reader.add(only)).toEqual({ a: 1 });
    expect(() => reader.add(new Uint8Array(3))).toThrow(/short/);
    expect(() => reader.add(new Uint8Array([0, 0, 0, 5, 0, 5, 1]))).toThrow(/range/);
    expect(() => { for (let i = 0; i < 100; i++) reader.add(new Uint8Array([0, 1, 0, i, 0, 200, ...new Uint8Array(500)])); }).toThrow(/too long/);
    expect(() => bleChunks('x', { mtu: 9 })).toThrow(/MTU/);
  });
});

it('agrees with spec/vectors/local-channels.json', async () => {
  const vectors = JSON.parse(readFileSync('spec/vectors/local-channels.json', 'utf8'));
  expect(vectors.ble_service).toEqual({ ...BLE });
  for (const c of vectors.qr) {
    expect(await qrFrames(c.value, { size: c.size }), c.name).toEqual(c.frames);
    expect((await readAll(createQrReader(), c.frames)).value).toEqual(c.value);
  }
  for (const c of vectors.ble) {
    expect(bleChunks(c.value, { mtu: c.mtu, seq: c.seq }).map(b64u), c.name).toEqual(c.chunks);
    const reader = createBleReader(); let last; for (const chunk of c.chunks) last = reader.add(unb64u(chunk));
    expect(last).toEqual(c.value);
  }
});

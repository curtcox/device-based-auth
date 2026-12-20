// Conformance vectors for the framing of local channels (spec/local-channels.md). The QR digest and
// the Bluetooth checksum are recomputed here with node:crypto and a table, not with the code under
// test, and the generator refuses to write a file the code disagrees with.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { BLE, b64u, bleChunks, qrFrames } from '../packages/verify/src/index.js';

const table = Array.from({ length: 256 }, (_, i) => { let c = i << 8; for (let k = 0; k < 8; k++) c = c & 0x8000 ? (c << 1 ^ 0x1021) & 0xffff : c << 1 & 0xffff; return c; });
const crc = bytes => bytes.reduce((c, b) => (c << 8 & 0xffff) ^ table[c >> 8 ^ b], 0xffff);
const values = [
  ['a hello', { hello: { from: `device:dk_${'A'.repeat(43)}`, chal: 'B'.repeat(43) } }],
  ['text outside ASCII', { body: 'Ann’s café 🙂', n: [1, null, true] }],
  ['several pieces', { message: { message: 'm'.repeat(500), credential: 'c '.repeat(250) } }]
];
const qr = []; const ble = [];
for (const [name, value] of values) {
  const text = JSON.stringify(value).replace(/[^\x00-\x7e]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`); // eslint-disable-line no-control-regex
  for (const size of [120, 600]) {
    const frames = await qrFrames(value, { size }); const id = createHash('sha256').update(text).digest('base64url').slice(0, 8);
    const expected = text.match(new RegExp(`.{1,${size}}`, 'g')).map((part, i, all) => `dba1:${id}:${i + 1}/${all.length}:${part}`);
    if (JSON.stringify(frames) !== JSON.stringify(expected)) throw new Error(`${name}: the code disagrees with the spec (QR)`);
    qr.push({ name, size, value, frames });
  }
  for (const [mtu, seq] of [[23, 0], [185, 258]]) {
    const json = Buffer.from(text); const whole = Buffer.concat([json, Buffer.from([crc(json) >> 8, crc(json) & 255])]);
    const count = Math.ceil(whole.length / (mtu - 9)); const head = i => { const b = Buffer.alloc(6); b.writeUInt16BE(seq, 0); b.writeUInt16BE(i, 2); b.writeUInt16BE(count, 4); return b; };
    const expected = Array.from({ length: count }, (_, i) => Buffer.concat([head(i), whole.subarray(i * (mtu - 9), (i + 1) * (mtu - 9))]).toString('base64url'));
    const chunks = bleChunks(value, { mtu, seq }).map(c => b64u(c));
    if (JSON.stringify(chunks) !== JSON.stringify(expected)) throw new Error(`${name}: the code disagrees with the spec (Bluetooth)`);
    if (mtu > 23 || text.length < 200) ble.push({ name, mtu, seq, value, chunks });
  }
}
const description = 'Framing of local channels (spec/local-channels.md). qr: value becomes these code texts with size characters of JSON each, and they read back to it in any order. ble: value becomes these chunks (base64url) at this MTU, as message seq.';
writeFileSync('spec/vectors/local-channels.json', `${JSON.stringify({ description, ble_service: BLE, qr, ble }, null, 2)}\n`);
console.log(`wrote ${qr.length + ble.length} cases`);

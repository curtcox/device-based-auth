/**
 * Finding `dba peer listen --lan` on the local network (spec/local-channels.md §3): DNS service
 * discovery (RFC 6763) over multicast DNS (RFC 6762), IPv4, only the parts this needs. Everything
 * heard is a hint from a stranger; the handshake decides who it is.
 */
import { createSocket } from 'node:dgram';
import { DEVICE_KEY_ID } from '@devicebasedauth/verify';

export const SERVICE = '_dba-peer._tcp.local';
const GROUP = '224.0.0.251'; const PORT = 5353; const TTL = 120;
const TYPE = { A: 1, PTR: 12, TXT: 16, SRV: 33 };

const nameBytes = name => Buffer.concat([...name.split('.').flatMap(label => { const b = Buffer.from(label); return [Buffer.from([b.length]), b]; }), Buffer.from([0])]);
const u16 = n => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };

/** A DNS packet. questions: [{ name, type }], answers: [{ name, type, data (Buffer) }]. */
export function encodePacket({ id = 0, response = false, questions = [], answers = [] }) {
  return Buffer.concat([u16(id), u16(response ? 0x8400 : 0), u16(questions.length), u16(answers.length), u16(0), u16(0),
    ...questions.flatMap(q => [nameBytes(q.name), u16(q.type), u16(1)]),
    ...answers.flatMap(a => { const ttl = Buffer.alloc(4); ttl.writeUInt32BE(TTL); return [nameBytes(a.name), u16(a.type), u16(1), ttl, u16(a.data.length), a.data]; })]);
}

/** Read a packet from the network. Throws on anything malformed. */
export function decodePacket(packet) {
  let at = 12;
  const readName = () => {
    const labels = []; let pos = at; let jumped = false;
    for (let steps = 0; steps < 64; steps++) {
      const length = packet.readUInt8(pos);
      if (length === 0) { if (!jumped) at = pos + 1; return labels.join('.'); }
      if (length >= 0xc0) { const to = packet.readUInt16BE(pos) & 0x3fff; if (!jumped) at = pos + 2; jumped = true; pos = to; continue; }
      if (length > 63 || pos + 1 + length > packet.length) break;
      labels.push(packet.toString('utf8', pos + 1, pos + 1 + length)); pos += 1 + length;
    }
    throw new RangeError('Malformed name');
  };
  const take = n => { const v = n === 2 ? packet.readUInt16BE(at) : packet.readUInt32BE(at); at += n; return v; };
  const [id, flags, qd, an, ns, ar] = [0, 2, 4, 6, 8, 10].map(i => packet.readUInt16BE(i));
  if (qd + an + ns + ar > 64) throw new RangeError('Too many records');
  const questions = []; const answers = [];
  for (let i = 0; i < qd; i++) { const name = readName(); const type = take(2); take(2); questions.push({ name, type }); }
  for (let i = 0; i < an + ns + ar; i++) {
    const name = readName(); const type = take(2); take(2); take(4); const length = take(2); const end = at + length;
    if (end > packet.length) throw new RangeError('Malformed record');
    const record = { name, type };
    if (type === TYPE.PTR) record.target = readName();
    else if (type === TYPE.SRV) record.port = packet.readUInt16BE(at + 4);
    else if (type === TYPE.TXT) { record.texts = []; for (let p = at; p < end; p += 1 + packet[p]) record.texts.push(packet.toString('utf8', p + 1, Math.min(end, p + 1 + packet[p]))); }
    at = end; answers.push(record);
  }
  return { id, response: (flags & 0x8000) !== 0, questions, answers };
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Announce a listener until close(). `group: null` (tests) listens on `address` alone. */
export function advertise({ port, device, group = GROUP, mdnsPort = PORT, address, onError, onReady }) {
  const instance = `dba-${device.slice(3, 11)}.${SERVICE}`; const host = `dba-${device.slice(3, 11)}.local`;
  const socket = createSocket({ type: 'udp4', reuseAddr: true });
  const answers = [
    { name: SERVICE, type: TYPE.PTR, data: nameBytes(instance) },
    { name: instance, type: TYPE.SRV, data: Buffer.concat([u16(0), u16(0), u16(port), nameBytes(host)]) },
    { name: instance, type: TYPE.TXT, data: Buffer.concat(['v=1', `device=${device}`].map(t => Buffer.concat([Buffer.from([t.length]), Buffer.from(t)]))) }
  ];
  let open = true;
  const close = () => { if (open) { open = false; socket.close(); } };
  socket.on('error', error => { close(); onError?.(error); });
  socket.on('message', (packet, from) => {
    let asked; try { asked = decodePacket(packet); } catch { return; }
    const questions = asked.questions.filter(q => (q.type === TYPE.PTR || q.type === 255) && same(q.name, SERVICE));
    if (asked.response || !questions.length) return;
    // A one-off query (RFC 6762 §6.7) is answered to its sender, with its id and question.
    if (from.port !== mdnsPort || !group) socket.send(encodePacket({ id: asked.id, response: true, questions, answers }), from.port, from.address);
    else socket.send(encodePacket({ response: true, answers }), mdnsPort, group);
  });
  socket.bind(mdnsPort, address, () => {
    if (group) { try { socket.addMembership(group); socket.setMulticastTTL(255); } catch (error) { close(); onError?.(error); return; } }
    onReady?.(socket.address().port);
  });
  return { close };
}

/** The listeners that answer within `wait` milliseconds: [{ device, address, port }]. */
export function browse({ wait = 3000, group = GROUP, mdnsPort = PORT } = {}) {
  return new Promise((resolve, reject) => {
    const socket = createSocket('udp4'); const found = new Map(); const id = Math.floor(Math.random() * 65536);
    const timers = [];
    const finish = done => { timers.forEach(clearTimeout); socket.close(); done(); };
    socket.on('error', error => finish(() => reject(error)));
    socket.on('message', (packet, from) => {
      let heard; try { heard = decodePacket(packet); } catch { return; }
      if (!heard.response || heard.id !== id || found.size >= 64) return;
      for (const { target } of heard.answers.filter(a => a.type === TYPE.PTR && same(a.name, SERVICE) && a.target)) {
        const of = type => heard.answers.find(a => a.type === type && same(a.name, target));
        const device = of(TYPE.TXT)?.texts?.find(t => t.startsWith('device='))?.slice(7); const port = of(TYPE.SRV)?.port;
        if (port && DEVICE_KEY_ID.test(device ?? '')) found.set(`${from.address}:${port}`, { device, address: from.address, port });
      }
    });
    const ask = () => socket.send(encodePacket({ id, questions: [{ name: SERVICE, type: TYPE.PTR }] }), mdnsPort, group, error => { if (error) finish(() => reject(error)); });
    socket.bind(0, () => { ask(); timers.push(setTimeout(ask, wait / 3)); timers.push(setTimeout(() => finish(() => resolve([...found.values()])), wait)); });
  });
}

/**
 * Bluetooth LE as a channel (spec/local-channels.md §4). Node has no Bluetooth of its own, so this
 * uses @stoprocent/noble (the side that connects) and @stoprocent/bleno (the side that listens) when
 * they are installed beside the CLI; neither is a dependency, because both compile native code.
 */
import { BLE, bleChunks, createBleReader } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';

const WAIT_MS = 120000;
const plain = uuid => uuid.replaceAll('-', '');

async function load(name) {
  try { const found = await import(name); return found.default ?? found; }
  catch { throw new UsageError(`Bluetooth needs a package that compiles native code. Install it beside the CLI: npm install ${name}`); }
}

/** Wait for an event, or fail after two minutes. */
function once(emitter, event, accept = () => true, what = event) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); emitter.removeListener(event, listener); };
    const listener = (...args) => { if (accept(...args)) { stop(); resolve(args[0]); } };
    const timer = setTimeout(() => { stop(); reject(new UsageError(`Gave up waiting for ${what}`)); }, WAIT_MS);
    emitter.on(event, listener);
  });
}
const powered = (radio, states) => states.includes(radio.state) ? null : once(radio, 'stateChange', state => {
  if (state === 'unauthorized' || state === 'unsupported') throw new UsageError(`Bluetooth is ${state} here`);
  return state === 'poweredOn';
}, 'Bluetooth to turn on');

/** Received values, in order, for whoever asks. */
function inbox() {
  const reader = createBleReader(); const ready = []; const waiting = [];
  return {
    push(chunk) {
      let value; try { value = reader.add(chunk); } catch { return; } // a damaged message is not answered, so the sender times out
      if (value === undefined) return;
      if (waiting.length) waiting.shift()(value ?? {}); else if (ready.length < 8) ready.push(value ?? {});
    },
    receive() {
      if (ready.length) return Promise.resolve(ready.shift());
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => { waiting.splice(waiting.indexOf(done), 1); reject(new UsageError('The other device stopped answering')); }, WAIT_MS);
        const done = value => { clearTimeout(timer); resolve(value); };
        waiting.push(done);
      });
    }
  };
}

/** Connect to the first device offering the service. */
export async function bleCentral({ noble } = {}) {
  const radio = noble ?? await load('@stoprocent/noble');
  await powered(radio, ['poweredOn']);
  const seen = once(radio, 'discover', () => true, 'a device that is listening over Bluetooth');
  await radio.startScanningAsync([plain(BLE.service)], false);
  const peripheral = await seen.finally(() => radio.stopScanningAsync());
  await peripheral.connectAsync();
  const { characteristics } = await peripheral.discoverSomeServicesAndCharacteristicsAsync([plain(BLE.service)], [plain(BLE.inbox), plain(BLE.outbox)]);
  const [to, from] = [BLE.inbox, BLE.outbox].map(uuid => characteristics.find(c => plain(c.uuid) === plain(uuid)));
  if (!to || !from) { await peripheral.disconnectAsync(); throw new UsageError('That Bluetooth device does not offer the DBA service'); }
  const box = inbox(); let seq = 0;
  from.on('data', chunk => box.push(chunk));
  await from.subscribeAsync();
  return {
    replies: true, receive: box.receive,
    async send(value) { for (const chunk of bleChunks(value, { mtu: peripheral.mtu ?? 23, seq: seq++ & 0xffff })) await to.writeAsync(Buffer.from(chunk), false); },
    async close() { await peripheral.disconnectAsync(); }
  };
}

/** Offer the service and wait for one device to subscribe. */
export async function blePeripheral({ bleno } = {}) {
  const radio = bleno ?? await load('@stoprocent/bleno');
  await powered(radio, ['poweredOn']);
  const box = inbox(); let seq = 0; let subscriber = null; let subscribed; let drained = null;
  const someone = new Promise(resolve => { subscribed = resolve; });
  const incoming = new radio.Characteristic({
    uuid: plain(BLE.inbox), properties: ['write', 'writeWithoutResponse'],
    onWriteRequest: (...args) => { const [data, done] = [args.find(a => a instanceof Uint8Array), args.at(-1)]; box.push(data); done(0); }
  });
  const outgoing = new radio.Characteristic({
    uuid: plain(BLE.outbox), properties: ['notify'],
    onSubscribe: (...args) => { const [size, update] = args.slice(-2); subscriber = { size, update }; subscribed(); },
    onUnsubscribe: () => { subscriber = null; drained?.(); },
    onNotify: () => drained?.()
  });
  const service = new radio.PrimaryService({ uuid: plain(BLE.service), characteristics: [incoming, outgoing] });
  await radio.startAdvertisingAsync('dba', [plain(BLE.service)]);
  await radio.setServicesAsync([service]);
  return {
    replies: true, receive: box.receive,
    async send(value) {
      await someone;
      if (!subscriber) throw new UsageError('The other device disconnected');
      for (const chunk of bleChunks(value, { mtu: subscriber.size + 3, seq: seq++ & 0xffff })) {
        const sent = new Promise(resolve => { drained = resolve; });
        if (!subscriber) throw new UsageError('The other device disconnected');
        subscriber.update(Buffer.from(chunk)); await sent;
      }
    },
    async close() { await radio.stopAdvertisingAsync(); }
  };
}

/**
 * `dba peer listen|connect` (spec/peers.md): this device and another prove to each other which
 * device they are and what they may do, over HTTP between them or over a nearby channel (--lan,
 * --qr, --ble; spec/local-channels.md). No DBA server carries any of it.
 */
import { createServer } from 'node:http';
import { createPeer, createVerifier, credentialDeviceKeyId, decodeJws, VerificationError } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { out, note, usableDevice } from './profile.js';
import { advertise, browse } from './mdns.js';
import { qrChannel } from './local-qr.js';
import { bleCentral, blePeripheral } from './local-ble.js';

const EXPECT = '[--peer device:dk_…|role:role_…,…] [--action ACTION [--res RESOURCE]] [--audience SITE] [--json]';
const USAGE = `Usage: dba peer listen [--port N] [--host ADDRESS] [--lan|--qr|--ble] [--as NAME,…] [--once] ${EXPECT}\n       dba peer connect URL|--lan|--qr|--ble ${EXPECT}`;
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
const MAX_BODY = 65536; const MAX_WAITING = 100; const WAIT_MS = 120000;

/** The options of createPeer for this device and what the command line expects of the other. */
function sideOf(profile, { key, credential }, options, fetch) {
  const names = String(options.peer ?? '').split(',').map(n => n.trim()).filter(Boolean);
  if (!names.length && !options.action) throw new UsageError(`Say who the other device must be (--peer) or what it must be allowed to do (--action).\n${USAGE}`);
  const mine = decodeJws(credential).payload.aud;
  const audience = options.audience ?? (mine.length === 1 ? mine[0] : null);
  if (!audience) throw new UsageError(`This device's credential is for ${mine.join(', ')}: say which site the other device's is for with --audience`);
  const me = `device:${credentialDeviceKeyId(decodeJws(credential).payload)}`;
  const side = { me, verifier: createVerifier({ audience, names: [me, ...String(options.as ?? '').split(',').map(n => n.trim()).filter(Boolean)], issuer: profile.origin, ...(fetch ? { fetch } : {}) }), privateKey: key.privateKey, publicJwk: key.publicJwk, credential,
    expect: { ...(names.length ? { names } : {}), ...(options.action ? { action: options.action, resource: options.res } : {}) } };
  try { createPeer(side); } catch (error) { throw new UsageError(`${error.message}\n${USAGE}`); }
  return side;
}

/**
 * Check a message handed over locally ({ message, credential }, spec/messages.md): for this device or
 * the roles in --as, and from a peer and for an action the command line expects.
 */
async function checkMessage(side, { message, credential }) {
  const result = await side.verifier.verifyMessage(message, credential);
  if (!result.allow) return result;
  const { names, action, resource } = side.expect;
  const refuse = (code, why) => ({ ...result, allow: false, code, message: why });
  if (action !== undefined && (result.action !== action || (resource !== undefined && result.resource !== resource))) return refuse('unexpected_action', 'The message asks for something else');
  if (names && !names.includes(`device:${result.from}`)) {
    const roles = await Promise.all(names.filter(n => n.startsWith('role:')).map(n => side.verifier.readRole(n.slice(5), result.credential)));
    if (!roles.some(role => role?.members.includes(result.from))) return refuse('wrong_peer', 'The message is from another device');
  }
  return result;
}

/** What to print about the other device. */
function report(result, { json }) {
  const { allow, code, message, from, account, reasons, claims } = result;
  if (json) return out(JSON.stringify({ allow, code, ...(message ? { message } : {}), from, account, reasons, ...(claims ? { claims } : {}) }));
  out(`${allow ? 'Accepted' : 'Refused'}${from ? ` ${from} (account ${clean(account)})` : ''}: ${clean(code)}${message ? ` (${clean(message)})` : ''}`);
  if (claims) out(`It asks: ${clean(claims.act)}${claims.res ? ` on ${clean(claims.res)}` : ''}${claims.body === undefined ? '' : `, with ${clean(JSON.stringify(claims.body))}`}`);
}

/**
 * The HTTP side of a listener: POST { hello } answers { id, answer }; POST { id, finish } answers
 * { allow, code }, and so does POST { message: { message, credential } } for a device message.
 * `onResult` hears about every finished handshake and every message.
 */
export function peerHandler(side, onResult) {
  const waiting = new Map();
  const send = (response, status, body) => { response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body)); };
  async function handle(given) {
    const now = Date.now();
    for (const [id, { until }] of waiting) if (until <= now) waiting.delete(id);
    if (given?.hello) {
      if (waiting.size >= MAX_WAITING) return [503, { code: 'busy', error: 'Too many handshakes are waiting; try again shortly' }];
      const peer = createPeer(side); const answer = await peer.answer(given.hello); const id = crypto.randomUUID();
      waiting.set(id, { peer, until: now + WAIT_MS });
      return [200, { id, answer }];
    }
    if (typeof given?.message?.message === 'string' && typeof given.message.credential === 'string') {
      const result = await checkMessage(side, given.message);
      await onResult?.(result);
      return [result.allow ? 200 : 403, { allow: result.allow, code: result.code }];
    }
    const found = waiting.get(given?.id);
    if (!found) return [400, { code: 'unknown_handshake', error: 'Send { hello } first, then { id, finish } within two minutes' }];
    waiting.delete(given.id);
    const result = await found.peer.accept(given.finish);
    await onResult?.(result);
    return [result.allow ? 200 : 403, { allow: result.allow, code: result.code }];
  }
  return async (request, response) => {
    try {
      if (request.method !== 'POST') return send(response, 405, { code: 'method_not_allowed', error: 'POST a handshake message (spec/peers.md)' });
      let text = '';
      for await (const chunk of request) { text += chunk; if (text.length > MAX_BODY) return send(response, 413, { code: 'too_large', error: 'A handshake message is at most 64 KiB' }); }
      let given; try { given = JSON.parse(text); } catch { return send(response, 400, { code: 'invalid_json', error: 'Expected JSON' }); }
      return send(response, ...await handle(given));
    } catch (error) {
      if (error instanceof VerificationError) return send(response, 400, { code: error.code, error: error.message });
      note(`dba: ${error.stack || error.message}`);
      return send(response, 500, { code: 'internal_error', error: 'The listener failed; see its output' });
    }
  };
}

/** One conversation over a channel that carries whole values both ways (QR codes, Bluetooth). */
async function converse(side, channel, role, options) {
  try {
    const peer = createPeer(side);
    if (role === 'connect') {
      await channel.send({ hello: peer.hello() });
      const result = await peer.finish((await channel.receive()).answer);
      report(result, options);
      if (!result.allow) return 1;
      await channel.send({ finish: result.finish });
      if (!channel.replies) { note('Show this to the other device; it says whether it accepts this one.'); return 0; }
      return heard(await channel.receive());
    }
    const first = await channel.receive();
    let result;
    if (first.message) result = await checkMessage(side, first.message);
    else { await channel.send({ answer: await peer.answer(first.hello) }); result = await peer.accept((await channel.receive()).finish); }
    report(result, options);
    if (channel.replies) await channel.send({ allow: result.allow, code: result.code });
    return result.allow ? 0 : 1;
  } catch (error) {
    if (error instanceof VerificationError) { report({ allow: false, code: error.code, message: error.message, reasons: [] }, options); return 1; }
    throw error;
  } finally { await channel.close(); }
}

/** What the other device said about this one. */
function heard(answer) {
  if (answer?.allow === true) note('The other device accepted this one.');
  else note(`The other device refused this one: ${clean(answer?.code)}`);
  return answer?.allow === true ? 0 : 1;
}

async function listen(profile, options, { fetch, onListening, lines, show, ble, mdns }) {
  if (options.qr || options.ble) {
    const side = sideOf(profile, await usableDevice(profile), options, fetch);
    const channel = options.qr ? qrChannel({ lines, show }) : await blePeripheral({ bleno: ble });
    note(options.qr ? `This is ${side.me}. Scan the other device's codes into this terminal.` : `This is ${side.me}, waiting over Bluetooth.`);
    return converse(side, channel, 'listen', options);
  }
  const port = Number(options.port ?? 0); const host = options.host ?? (options.lan ? '0.0.0.0' : '127.0.0.1');
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port takes a port number');
  const device = await usableDevice(profile); const side = sideOf(profile, device, options, fetch);
  let notice = null;
  return new Promise((resolve, reject) => {
    const server = createServer(peerHandler(side, result => {
      report(result, options);
      // The answer to the other device goes out before this stops.
      if (options.once) setImmediate(() => { notice?.close(); server.close(() => resolve(result.allow ? 0 : 1)); });
    }));
    server.keepAliveTimeout = 1;
    server.on('error', reject);
    server.listen(port, host, () => {
      const url = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}/`;
      note(`This is ${side.me}, listening at ${url}${options.lan ? ' and announced on the local network' : ''}`);
      if (options.lan) notice = advertise({ port: server.address().port, device: side.me.slice(7), ...mdns, onError: error => { notice = null; note(`Could not announce this on the local network (${error.message}); give the other device the address instead`); } });
      onListening?.(url);
    });
  });
}

/** POST a JSON body to a listener; { ok, answer }. */
export async function postLocal(target, body, send = globalThis.fetch) {
  const response = await send(target, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(WAIT_MS) });
  const text = await response.text();
  try { return { ok: response.ok, answer: JSON.parse(text) }; } catch { throw new UsageError(`${target} did not answer as dba peer listen does`); }
}

/** The listeners on the local network that say they are one of `names` (or any, when none is a device). */
export async function nearby(names, mdns) {
  const devices = names.filter(n => n.startsWith('device:')).map(n => n.slice(7)); const onlyDevices = devices.length === names.length && names.length > 0;
  const found = (await browse(mdns)).filter(f => !onlyDevices || devices.includes(f.device));
  if (!found.length) throw new UsageError(onlyDevices ? 'That device is not listening on this network (dba peer listen --lan)' : 'No device is listening on this network (dba peer listen --lan)');
  return found;
}

async function connect(profile, options, url, { fetch, send, lines, show, ble, mdns }) {
  let target = null;
  if (url) { try { target = new URL(url); } catch { throw new UsageError(USAGE); } }
  const side = sideOf(profile, await usableDevice(profile), options, fetch);
  if (options.qr || options.ble) return converse(side, options.qr ? qrChannel({ lines, show }) : await bleCentral({ noble: ble }), 'connect', options);
  if (target) return shake(side, options, target, send);
  // What a listener announces is only a hint: the handshake decides, and the first accepted one wins.
  let status = 1;
  for (const { address, port } of await nearby(side.expect.names ?? [], mdns)) {
    status = await shake(side, options, new URL(`http://${address}:${port}/`), send);
    if (status === 0) break;
  }
  return status;
}

async function shake(side, options, target, send) {
  const peer = createPeer(side);
  const started = await postLocal(target, { hello: peer.hello() }, send);
  if (!started.ok) throw new UsageError(`The other device would not start: ${clean(started.answer.error ?? started.answer.code)}`);
  const result = await peer.finish(started.answer.answer);
  report(result, options);
  if (!result.allow) return 1;
  return heard((await postLocal(target, { id: started.answer.id, finish: result.finish }, send)).answer);
}

export async function peerCommand(profile, { options, positionals: [sub, url] }, io = {}) {
  const channels = ['lan', 'qr', 'ble'].filter(name => options[name]).length;
  if (sub === 'listen' && channels <= 1) return listen(profile, options, io);
  if (sub === 'connect' && channels + (url ? 1 : 0) === 1) return connect(profile, options, url, io);
  throw new UsageError(USAGE);
}

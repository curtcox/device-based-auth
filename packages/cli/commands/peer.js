/**
 * `dba peer listen|connect` (spec/peers.md): this device and another prove to each other which
 * device they are and what they may do, over HTTP between them. No DBA server carries any of it.
 */
import { createServer } from 'node:http';
import { createPeer, createVerifier, credentialDeviceKeyId, decodeJws, VerificationError } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { out, note, usableDevice } from './profile.js';

const EXPECT = '[--peer device:dk_…|role:role_…,…] [--action ACTION [--res RESOURCE]] [--audience SITE] [--json]';
const USAGE = `Usage: dba peer listen [--port N] [--host ADDRESS] [--once] ${EXPECT}\n       dba peer connect URL ${EXPECT}`;
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
const MAX_BODY = 65536; const MAX_WAITING = 100; const WAIT_MS = 120000;

/** The options of createPeer for this device and what the command line expects of the other. */
function sideOf(profile, { key, credential }, options, fetch) {
  const names = String(options.peer ?? '').split(',').map(n => n.trim()).filter(Boolean);
  if (!names.length && !options.action) throw new UsageError(`Say who the other device must be (--peer) or what it must be allowed to do (--action).\n${USAGE}`);
  const mine = decodeJws(credential).payload.aud;
  const audience = options.audience ?? (mine.length === 1 ? mine[0] : null);
  if (!audience) throw new UsageError(`This device's credential is for ${mine.join(', ')}: say which site the other device's is for with --audience`);
  const side = { verifier: createVerifier({ audience, issuer: profile.origin, ...(fetch ? { fetch } : {}) }), privateKey: key.privateKey, publicJwk: key.publicJwk, credential,
    expect: { ...(names.length ? { names } : {}), ...(options.action ? { action: options.action, resource: options.res } : {}) } };
  try { createPeer(side); } catch (error) { throw new UsageError(`${error.message}\n${USAGE}`); }
  return side;
}

/** What to print about the other device. */
function report(result, { json }) {
  const { allow, code, message, from, account, reasons } = result;
  if (json) out(JSON.stringify({ allow, code, ...(message ? { message } : {}), from, account, reasons }));
  else out(`${allow ? 'Accepted' : 'Refused'}${from ? ` ${from} (account ${clean(account)})` : ''}: ${clean(code)}${message ? ` (${clean(message)})` : ''}`);
}

/**
 * The HTTP side of a listener: POST { hello } answers { id, answer }; POST { id, finish } answers
 * { allow, code }. `onResult` hears about every finished handshake.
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

async function listen(profile, options, { fetch, onListening }) {
  const port = Number(options.port ?? 0); const host = options.host ?? '127.0.0.1';
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new UsageError('--port takes a port number');
  const device = await usableDevice(profile); const side = sideOf(profile, device, options, fetch);
  return new Promise((resolve, reject) => {
    const server = createServer(peerHandler(side, result => {
      report(result, options);
      // The answer to the other device goes out before this stops.
      if (options.once) setImmediate(() => server.close(() => resolve(result.allow ? 0 : 1)));
    }));
    server.keepAliveTimeout = 1;
    server.on('error', reject);
    server.listen(port, host, () => {
      const url = `http://${host.includes(':') ? `[${host}]` : host}:${server.address().port}/`;
      note(`This is device:${credentialDeviceKeyId(decodeJws(device.credential).payload)}, listening at ${url}`);
      onListening?.(url);
    });
  });
}

async function connect(profile, options, url, { fetch, send = globalThis.fetch }) {
  let target; try { target = new URL(url); } catch { throw new UsageError(USAGE); }
  const peer = createPeer(sideOf(profile, await usableDevice(profile), options, fetch));
  const post = async body => {
    const response = await send(target, { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const text = await response.text(); let answer;
    try { answer = JSON.parse(text); } catch { throw new UsageError(`${target} did not answer as dba peer listen does`); }
    return { ok: response.ok, answer };
  };
  const started = await post({ hello: peer.hello() });
  if (!started.ok) throw new UsageError(`The other device would not start: ${clean(started.answer.error ?? started.answer.code)}`);
  const result = await peer.finish(started.answer.answer);
  report(result, options);
  if (!result.allow) return 1;
  const { answer } = await post({ id: started.answer.id, finish: result.finish });
  if (answer.allow === true) note('The other device accepted this one.');
  else note(`The other device refused this one: ${clean(answer.code)}`);
  return answer.allow === true ? 0 : 1;
}

export async function peerCommand(profile, { options, positionals: [sub, url] }, io = {}) {
  if (sub === 'listen') return listen(profile, options, io);
  if (sub === 'connect' && url) return connect(profile, options, url, io);
  throw new UsageError(USAGE);
}

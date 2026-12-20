/**
 * `dba message sign|verify` (spec/messages.md): an authorization request signed by this device that
 * may travel through anything, printed with its credential as one JSON object.
 */
import { readFile } from 'node:fs/promises';
import { createMessage, createVerifier, isAddressee } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { out, usableDevice } from './profile.js';

const SIGN = 'Usage: dba message sign --act ACTION --to AUDIENCE|device:dk_…|role:role_… [--res RESOURCE] [--via ADDRESS] [--body FILE|-] [--ttl SECONDS]';
const VERIFY = 'Usage: dba message verify [FILE|-] --audience SITE [--as NAME,…] [--json]';
const read = (path, readStdin) => path === '-' ? readStdin() : readFile(path, 'utf8');
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');

async function sign(profile, options, readStdin) {
  if (!options.act || !options.to) throw new UsageError(SIGN);
  let body;
  if (options.body !== undefined) { try { body = JSON.parse(await read(options.body, readStdin)); } catch { throw new UsageError('--body must hold a JSON value'); } }
  const { key, credential } = await usableDevice(profile);
  try {
    const message = await createMessage({ privateKey: key.privateKey, publicJwk: key.publicJwk, credential, act: options.act, res: options.res, to: options.to, via: options.via, body, ttl: secondsOption(options.ttl, 'ttl') });
    out(JSON.stringify({ message, credential }));
  } catch (error) { throw error.code === 'invalid_message' ? new UsageError(error.message) : error; }
  return 0;
}

async function verify(profile, options, path, { readStdin, fetch }) {
  if (!options.audience) throw new UsageError(VERIFY);
  let given;
  try { given = JSON.parse(await read(path, readStdin)); } catch { given = null; }
  if (typeof given?.message !== 'string' || typeof given?.credential !== 'string') throw new UsageError('Expected the JSON object dba message sign prints: { "message", "credential" }');
  const names = String(options.as ?? '').split(',').map(n => n.trim()).filter(Boolean);
  if (!names.every(n => isAddressee(n) && n.includes(':'))) throw new UsageError('--as takes device:dk_… and role:role_… names');
  // One process checks one message, so it cannot say whether another already used it.
  const verifier = createVerifier({ audience: options.audience, issuer: profile.origin, ...(names.length ? { names } : {}), messageReplay: false, ...(fetch ? { fetch } : {}) });
  const { allow, code, message: why, action, resource, from, account, reasons, claims } = await verifier.verifyMessage(given.message, given.credential);
  if (options.json) out(JSON.stringify({ allow, code, ...(why ? { message: why } : {}), action, resource, from, account, reasons, claims }, null, 2));
  else {
    out(`${allow ? 'Allowed' : 'Refused'}: ${clean(code)}${why ? ` (${clean(why)})` : ''}`);
    if (claims) out(`From ${from} (account ${clean(account)}), to ${claims.to}: ${clean(action)}${resource ? ` on ${clean(resource)}` : ''}`);
    if (allow) out('Not checked here: whether this message was used before. A service that acts on messages must remember them.');
  }
  return allow ? 0 : 1;
}

export async function messageCommand(profile, { options, positionals }, { readStdin = () => readFile(0, 'utf8'), fetch } = {}) {
  const [sub, path = '-'] = positionals;
  if (sub === 'sign') return sign(profile, options, readStdin);
  if (sub === 'verify') return verify(profile, options, path, { readStdin, fetch });
  throw new UsageError(`${SIGN}\n${VERIFY}`);
}

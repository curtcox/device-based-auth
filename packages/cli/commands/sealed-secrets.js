/**
 * Secrets that a change request makes: an API key's (`dba keys`) and an enrollment token's
 * (`dba enrollment-tokens`). Each is asked for sealed to a one-time key made here, collected once
 * with the device that asked, kept in the OS secret store or a file only this user can read, read
 * back whole, and never printed except by `secret`, for piping on. Or it goes straight to a command
 * (secret-command.js), and this computer keeps no copy.
 */
import { open, chmod, rm } from 'node:fs/promises';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { SECRET_SERVICE } from '../device-key.js';
import { sealingKey, openSealed } from '@devicebasedauth/verify';
import { requestChange, reportChange, waitForChange } from './changes.js';
import { findCommand, giveSecret } from './secret-command.js';
import { out, note, ensureDir, readJsonFile, readTextFile, writePrivate, usableDevice } from './profile.js';

const NO_STORE = 'This system has no OS secret store dba can use: say where to keep the secret with --out FILE, or give it to a command with -- COMMAND';
const CHANGE_ID = /^chg_[A-Za-z0-9]{1,64}$/;

/** The program to give the secret to, checked before anything is asked or collected; null without one. */
async function receiver(options, command) {
  if (!command) return null;
  if (options.out) throw new UsageError('Give the secret to a command or keep it with --out FILE, not both');
  return findCommand(command);
}

/** Write a new file only this user can read; refuses to replace one. */
async function writeNew(path, text) {
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(text); } finally { await file.close(); }
  await chmod(path, 0o600);
}

/** Where a secret goes when the OS store did not keep all of it. */
const fallbackPath = (profile, id) => `${profile.paths.dir}/${id}.secret`;
/** How to read a stored secret back. */
const readBack = (command, profile, id) => profile.secrets?.backend === 'macos-keychain'
  ? `security find-generic-password -s ${SECRET_SERVICE} -a ${id} -w`
  : profile.secrets?.backend === 'secret-service' ? `secret-tool lookup service ${SECRET_SERVICE} account ${id}` : `dba ${command} secret ${id}`;

/** Keep the secret where asked and read it back: some stores cut long secrets short without saying so. */
async function storeSecret(command, profile, id, secret, path) {
  if (path) {
    await writeNew(path, `${secret}\n`);
    if ((await readTextFile(path))?.trim() !== secret) throw new Error(`${path} does not hold the whole secret`);
    return `Saved its secret in ${path}, checked whole. Only you can read that file.`;
  }
  let kept = false;
  try { kept = await profile.secrets.save(id, secret) && await profile.secrets.load(id) === secret; } catch { /* kept in a file below */ }
  if (kept) return `Saved its secret in ${profile.secrets.name}, checked whole. Read it with: ${readBack(command, profile, id)}`;
  // It can be collected only once, so it must not be lost now.
  const fallback = fallbackPath(profile, id);
  await writePrivate(fallback, `${secret}\n`);
  return `${profile.secrets.name} did not keep the whole secret, so it is in ${fallback}, which only you can read. Move it where you need it.`;
}

/** `forget`: drop this computer's copies of a secret, which goes on working wherever else it is. */
const forgetCommand = (command, ID, placeholder) => async (profile, options, id) => {
  if (!ID.test(id ?? '')) throw new UsageError(`Usage: dba ${command} forget ${placeholder}`);
  const stored = Boolean(await profile.secrets?.load(id));
  const file = await readTextFile(fallbackPath(profile, id)) !== null;
  if (!stored && !file) throw new UsageError(`dba keeps no copy of the secret of ${id} on this computer (it does not track files made with --out)`);
  if (stored) {
    await profile.secrets.remove(id);
    if (await profile.secrets.load(id)) throw new Error(`${profile.secrets.name} still has the secret of ${id}`);
  }
  if (file) await rm(fallbackPath(profile, id), { force: true });
  if (options.json) out(JSON.stringify({ id, forgotten: true }, null, 2));
  else out(`Removed this computer's copy of the secret of ${id}. It still works wherever else the secret is; dba ${command} revoke ${id} stops it.`);
  return 0;
};

/**
 * The create, collect, secret and forget subcommands for one kind of secret.
 * @param {{ command: string, path: string, kind: string, what: string, file: string, field: string, id: RegExp, placeholder: string }} kind
 *   command: the dba command; path: its API route, where DELETE revokes one; kind: the change kind; what: its name for people; file: the name of the
 *   file kept while it waits; field: where /collect names the new id; id: the shape of that id, and
 *   placeholder its name in usage.
 */
export function sealedSecrets({ command, path: route, kind, what, file, field, id: ID, placeholder }) {
  /** What is needed to open the secret later, kept only until it is collected. */
  const waitingPath = (profile, change) => `${profile.paths.dir}/${file}-${change}.json`;
  /** The change's secret, still sealed. It is handed over once, so a lost answer loses the secret. */
  async function takeSealed(profile, device, { id, result }) {
    try { return await profile.client.request('POST', `/api/v1/change-requests/${encodeURIComponent(id)}/collect`, { device }); } catch (error) {
      if (error.code === 'network_error' || error.status >= 500) note(`dba: the answer did not arrive. Run dba ${command} collect ${id} again; if the secret was already collected, nobody has it: run dba ${command} revoke ${result?.id ?? placeholder}`);
      throw error;
    }
  }

  /** Collect an approved change's secret, open it and keep it, or give it to `receiving`. */
  async function collect(profile, device, change, { path, json, receiving }) {
    const waiting = await readJsonFile(waitingPath(profile, change.id));
    if (!waiting) throw new UsageError(`${change.id} was not asked for from this profile, or its secret was already collected`);
    if (receiving) return giveSecret(receiving, {
      command, what, json, waiting,
      take: async () => { const answer = await takeSealed(profile, device, change); return { id: answer[field], sealed: answer.sealed_secret }; },
      // The command may have run for long enough that the device's credential was renewed.
      revoke: async id => profile.client.request('DELETE', `${route}/${encodeURIComponent(id)}`, { device: await usableDevice(profile) }),
      done: () => rm(waitingPath(profile, change.id), { force: true })
    });
    const target = path ?? waiting.out ?? null;
    // It is given once, so there must be somewhere to keep it first.
    if (!target && !profile.secrets) throw new UsageError(NO_STORE);
    if (target && await readTextFile(target) !== null) throw new UsageError(`${target} exists; choose another --out`);
    const answer = await takeSealed(profile, device, change);
    const secret = await openSealed(waiting.private_jwk, answer.sealed_secret);
    const said = await storeSecret(command, profile, answer[field], secret, target);
    await rm(waitingPath(profile, change.id), { force: true });
    if (json) out(JSON.stringify({ id: answer[field], change: change.id, length: secret.length, stored: target ?? 'secret store' }, null, 2));
    else { out(`Created ${what} ${answer[field]} (${secret.length} characters).`); out(said); }
    return 0;
  }

  /** Ask for a new secret with these checked params, wait as asked, and collect it once approved. */
  async function create(profile, options, params, program) {
    const receiving = await receiver(options, program);
    if (!receiving && !options.out && !profile.secrets) throw new UsageError(NO_STORE);
    if (options.out && await readTextFile(options.out) !== null) throw new UsageError(`${options.out} exists; choose another --out`);
    const device = await usableDevice(profile);
    const seal = await sealingKey();
    const change = await requestChange(profile, { device }, {
      kind, params: { ...params, seal_to: seal.publicJwk }, waitSeconds: secondsOption(options.wait, 'wait'),
      // Before waiting, so that stopping here loses nothing.
      onAsked: async made => { await ensureDir(profile.paths.dir); await writePrivate(waitingPath(profile, made.id), JSON.stringify({ private_jwk: seal.privateJwk, ...(options.out ? { out: options.out } : {}) })); }
    });
    if (change.status === 'applied') return collect(profile, device, change, { json: options.json, receiving });
    const status = reportChange(change, options);
    if (status === 3) note(`Once it is approved, run dba ${command} collect ${change.id}${receiving ? ` -- ${receiving.name} … (the same command)` : ''}`);
    else await rm(waitingPath(profile, change.id), { force: true });
    return status;
  }

  async function collectCommand(profile, options, id, program) {
    if (!CHANGE_ID.test(id ?? '')) throw new UsageError(`Usage: dba ${command} collect CHANGE [--out FILE | -- COMMAND] [--wait SECONDS]`);
    const receiving = await receiver(options, program);
    const device = await usableDevice(profile);
    const change = await waitForChange(profile.client, { device }, id, { waitSeconds: secondsOption(options.wait, 'wait') ?? 0 });
    if (change.status !== 'applied') return reportChange(change, options);
    return collect(profile, device, change, { path: options.out, json: options.json, receiving });
  }

  async function secretCommand(profile, options, id) {
    if (!ID.test(id ?? '')) throw new UsageError(`Usage: dba ${command} secret ${placeholder}`);
    const secret = await profile.secrets?.load(id);
    if (!secret) throw new UsageError(`This computer's secret store has no secret for ${id}`);
    out(secret);
    return 0;
  }

  return { create, collect: collectCommand, secret: secretCommand, forget: forgetCommand(command, ID, placeholder) };
}

/** Run one of a secret kind's subcommands; only create and collect take a command to give the secret to. */
export async function runSecretsCommand(name, commands, profile, { options, positionals, program }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(commands, sub)) throw new UsageError(`Unknown ${name} command "${sub}" (${Object.keys(commands).join(', ')})`);
  if (program && !['create', 'collect'].includes(sub)) throw new UsageError(`dba ${name} ${sub} takes no command after --; create and collect do`);
  return commands[sub](profile, options, id, program);
}

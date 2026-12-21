/**
 * Secrets that a change request makes: an API key's (`dba keys`) and an enrollment token's
 * (`dba enrollment-tokens`). Each is asked for sealed to a one-time key made here, collected once
 * with the device that asked, kept in the OS secret store or a file only this user can read, read
 * back whole, and never printed except by `secret`, for piping on.
 */
import { open, chmod, rm } from 'node:fs/promises';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { SECRET_SERVICE } from '../device-key.js';
import { sealingKey, openSealed } from '@devicebasedauth/verify';
import { requestChange, reportChange, waitForChange } from './changes.js';
import { out, note, ensureDir, readJsonFile, readTextFile, writePrivate, usableDevice } from './profile.js';

const CHANGE_ID = /^chg_[A-Za-z0-9]{1,64}$/;

/** Write a new file only this user can read; refuses to replace one. */
async function writeNew(path, text) {
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(text); } finally { await file.close(); }
  await chmod(path, 0o600);
}

/**
 * The create, collect and secret subcommands for one kind of secret.
 * @param {{ command: string, kind: string, what: string, file: string, field: string, id: RegExp, placeholder: string }} kind
 *   command: the dba command; kind: the change kind; what: its name for people; file: the name of the
 *   file kept while it waits; field: where /collect names the new id; id: the shape of that id, and
 *   placeholder its name in usage.
 */
export function sealedSecrets({ command, kind, what, file, field, id: ID, placeholder }) {
  /** What is needed to open the secret later, kept only until it is collected. */
  const waitingPath = (profile, change) => `${profile.paths.dir}/${file}-${change}.json`;
  /** How to read a stored secret back. */
  const readBack = (profile, id) => profile.secrets?.backend === 'macos-keychain'
    ? `security find-generic-password -s ${SECRET_SERVICE} -a ${id} -w`
    : profile.secrets?.backend === 'secret-service' ? `secret-tool lookup service ${SECRET_SERVICE} account ${id}` : `dba ${command} secret ${id}`;

  /** Keep the secret where asked and read it back: some stores cut long secrets short without saying so. */
  async function storeSecret(profile, id, secret, path) {
    if (path) {
      await writeNew(path, `${secret}\n`);
      if ((await readTextFile(path))?.trim() !== secret) throw new Error(`${path} does not hold the whole secret`);
      return `Saved its secret in ${path}, checked whole. Only you can read that file.`;
    }
    let kept = false;
    try { kept = await profile.secrets.save(id, secret) && await profile.secrets.load(id) === secret; } catch { /* kept in a file below */ }
    if (kept) return `Saved its secret in ${profile.secrets.name}, checked whole. Read it with: ${readBack(profile, id)}`;
    // It can be collected only once, so it must not be lost now.
    const fallback = `${profile.paths.dir}/${id}.secret`;
    await writePrivate(fallback, `${secret}\n`);
    return `${profile.secrets.name} did not keep the whole secret, so it is in ${fallback}, which only you can read. Move it where you need it.`;
  }

  /** Collect an approved change's secret, open it and keep it. */
  async function collect(profile, device, change, { path, json }) {
    const waiting = await readJsonFile(waitingPath(profile, change));
    if (!waiting) throw new UsageError(`${change} was not asked for from this profile, or its secret was already collected`);
    const target = path ?? waiting.out ?? null;
    if (target && await readTextFile(target) !== null) throw new UsageError(`${target} exists; choose another --out`);
    const answer = await profile.client.request('POST', `/api/v1/change-requests/${encodeURIComponent(change)}/collect`, { device });
    const secret = await openSealed(waiting.private_jwk, answer.sealed_secret);
    const said = await storeSecret(profile, answer[field], secret, target);
    await rm(waitingPath(profile, change), { force: true });
    if (json) out(JSON.stringify({ id: answer[field], change, length: secret.length, stored: target ?? 'secret store' }, null, 2));
    else { out(`Created ${what} ${answer[field]} (${secret.length} characters).`); out(said); }
    return 0;
  }

  /** Ask for a new secret with these checked params, wait as asked, and collect it once approved. */
  async function create(profile, options, params) {
    if (!options.out && !profile.secrets) throw new UsageError('This system has no OS secret store dba can use: say where to keep the secret with --out FILE');
    if (options.out && await readTextFile(options.out) !== null) throw new UsageError(`${options.out} exists; choose another --out`);
    const device = await usableDevice(profile);
    const seal = await sealingKey();
    const change = await requestChange(profile, { device }, {
      kind, params: { ...params, seal_to: seal.publicJwk }, waitSeconds: secondsOption(options.wait, 'wait'),
      // Before waiting, so that stopping here loses nothing.
      onAsked: async made => { await ensureDir(profile.paths.dir); await writePrivate(waitingPath(profile, made.id), JSON.stringify({ private_jwk: seal.privateJwk, ...(options.out ? { out: options.out } : {}) })); }
    });
    if (change.status === 'applied') return collect(profile, device, change.id, { json: options.json });
    const status = reportChange(change, options);
    if (status === 3) note(`Once it is approved, run dba ${command} collect ${change.id}`);
    else await rm(waitingPath(profile, change.id), { force: true });
    return status;
  }

  async function collectCommand(profile, options, id) {
    if (!CHANGE_ID.test(id ?? '')) throw new UsageError(`Usage: dba ${command} collect CHANGE [--out FILE] [--wait SECONDS]`);
    const device = await usableDevice(profile);
    const change = await waitForChange(profile.client, { device }, id, { waitSeconds: secondsOption(options.wait, 'wait') ?? 0 });
    if (change.status !== 'applied') return reportChange(change, options);
    return collect(profile, device, id, { path: options.out, json: options.json });
  }

  async function secretCommand(profile, options, id) {
    if (!ID.test(id ?? '')) throw new UsageError(`Usage: dba ${command} secret ${placeholder}`);
    const secret = await profile.secrets?.load(id);
    if (!secret) throw new UsageError(`This computer's secret store has no secret for ${id}`);
    out(secret);
    return 0;
  }

  return { create, collect: collectCommand, secret: secretCommand };
}

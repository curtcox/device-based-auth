/**
 * `dba keys` (^api-keys-api): list, create and revoke the account's API keys from this device.
 * A new key needs the owner's approval. Its secret comes back sealed to a one-time key made here,
 * goes straight to the OS secret store or a file only this user can read, and is never printed.
 */
import { open, chmod, rm } from 'node:fs/promises';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { SECRET_SERVICE } from '../device-key.js';
import { sealingKey, openSealed } from '../sealed.js';
import { requestChange, reportChange, waitForChange } from './changes.js';
import { out, note, ensureDir, readJsonFile, readTextFile, writePrivate, usableDevice, accountAuth } from './profile.js';

const CHANGE_ID = /^chg_[A-Za-z0-9]{1,64}$/;
const KEY_ID = /^key_[A-Za-z0-9]{1,64}$/;
const clean = text => String(text ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '');
/** What is needed to open the secret later, kept only until it is collected. */
const waitingPath = (profile, change) => `${profile.paths.dir}/api-key-${change}.json`;

/** How to read a stored key back. */
const readBack = (profile, id) => profile.secrets?.backend === 'macos-keychain'
  ? `security find-generic-password -s ${SECRET_SERVICE} -a ${id} -w`
  : profile.secrets?.backend === 'secret-service' ? `secret-tool lookup service ${SECRET_SERVICE} account ${id}` : `dba keys secret ${id}`;

/** Write a new file only this user can read; refuses to replace one. */
async function writeNew(path, text) {
  const file = await open(path, 'wx', 0o600);
  try { await file.writeFile(text); } finally { await file.close(); }
  await chmod(path, 0o600);
}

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

/** Collect an approved key's secret, open it and keep it. */
async function collect(profile, device, change, { path, json }) {
  const waiting = await readJsonFile(waitingPath(profile, change));
  if (!waiting) throw new UsageError(`${change} was not asked for from this profile, or its secret was already collected`);
  const target = path ?? waiting.out ?? null;
  if (target && await readTextFile(target) !== null) throw new UsageError(`${target} exists; choose another --out`);
  const answer = await profile.client.request('POST', `/api/v1/change-requests/${encodeURIComponent(change)}/collect`, { device });
  const secret = await openSealed(waiting.private_jwk, answer.sealed_secret);
  const said = await storeSecret(profile, answer.key_id, secret, target);
  await rm(waitingPath(profile, change), { force: true });
  if (json) out(JSON.stringify({ id: answer.key_id, change, length: secret.length, stored: target ?? 'secret store' }, null, 2));
  else { out(`Created API key ${answer.key_id} (${secret.length} characters).`); out(said); }
  return 0;
}

async function create(profile, options) {
  const scopes = String(options.scopes ?? '').split(',').map(s => s.trim()).filter(Boolean);
  if (!options.name || !scopes.length) throw new UsageError('Usage: dba keys create --name TEXT --scopes a,b [--out FILE] [--wait SECONDS]');
  if (!options.out && !profile.secrets) throw new UsageError('This system has no OS secret store dba can use: say where to keep the secret with --out FILE');
  if (options.out && await readTextFile(options.out) !== null) throw new UsageError(`${options.out} exists; choose another --out`);
  const device = await usableDevice(profile);
  const seal = await sealingKey();
  const change = await requestChange(profile, { device }, {
    kind: 'key_create', params: { name: options.name, scopes, seal_to: seal.publicJwk }, waitSeconds: secondsOption(options.wait, 'wait'),
    // Before waiting, so that stopping here loses nothing.
    onAsked: async made => { await ensureDir(profile.paths.dir); await writePrivate(waitingPath(profile, made.id), JSON.stringify({ private_jwk: seal.privateJwk, ...(options.out ? { out: options.out } : {}) })); }
  });
  if (change.status === 'applied') return collect(profile, device, change.id, { json: options.json });
  const status = reportChange(change, options);
  if (status === 3) note(`Once it is approved, run dba keys collect ${change.id}`);
  else await rm(waitingPath(profile, change.id), { force: true });
  return status;
}

async function collectCommand(profile, options, id) {
  if (!CHANGE_ID.test(id ?? '')) throw new UsageError('Usage: dba keys collect CHANGE [--out FILE] [--wait SECONDS]');
  const device = await usableDevice(profile);
  const change = await waitForChange(profile.client, { device }, id, { waitSeconds: secondsOption(options.wait, 'wait') ?? 0 });
  if (change.status !== 'applied') return reportChange(change, options);
  return collect(profile, device, id, { path: options.out, json: options.json });
}

async function secretCommand(profile, options, id) {
  if (!KEY_ID.test(id ?? '')) throw new UsageError('Usage: dba keys secret KEY');
  const secret = await profile.secrets?.load(id);
  if (!secret) throw new UsageError(`This computer's secret store has no secret for ${id}`);
  out(secret);
  return 0;
}

async function revokeCommand(profile, options, id) {
  if (!KEY_ID.test(id ?? '')) throw new UsageError('Usage: dba keys revoke KEY');
  const revoked = await profile.client.request('DELETE', `/api/v1/keys/${encodeURIComponent(id)}`, { device: await usableDevice(profile) });
  await profile.secrets?.remove(id).catch(() => {});
  if (options.json) out(JSON.stringify(revoked, null, 2)); else out(`Revoked ${id} (${clean(revoked.name)}). Requests made with it are refused from now on.`);
  return 0;
}

async function listCommand(profile, options) {
  const { items } = await profile.client.request('GET', '/api/v1/keys', await accountAuth(profile, 'keys:read'));
  if (options.json) { out(JSON.stringify({ items }, null, 2)); return 0; }
  if (!items.length) out('No API keys.');
  const state = k => k.revoked_at ? 'revoked' : k.kind === 'oauth' ? 'app' : 'active';
  for (const k of items) out(`${k.id}  ${state(k)}  ${new Date(k.created_at).toISOString().slice(0, 10)}  ${clean(k.name)}  ${k.scopes.join(',')}`);
  return 0;
}

const COMMANDS = { list: listCommand, create, collect: collectCommand, secret: secretCommand, revoke: revokeCommand };

/** `dba keys list|create|collect|secret|revoke`. */
export async function keysCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(COMMANDS, sub)) throw new UsageError(`Unknown keys command "${sub}" (${Object.keys(COMMANDS).join(', ')})`);
  return COMMANDS[sub](profile, options, id);
}

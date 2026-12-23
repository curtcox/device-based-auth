/**
 * Giving a new secret to a command (`dba keys create … -- COMMAND`, ^key-to-command): on its
 * standard input and nowhere else, so nothing else ever holds it. The command is found before
 * anyone is asked, and when it fails the secret is revoked, because nobody can say who has it.
 */
import { spawn } from 'node:child_process';
import { access, constants, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, resolve } from 'node:path';
import { openSealed } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { out, note } from './profile.js';

async function runnable(path) {
  try { await access(path, constants.X_OK); return (await stat(path)).isFile(); } catch { return false; }
}

/**
 * The program a command line names, found as a shell would: { name, path, args }. Throws a
 * UsageError when there is none, so a typo is caught before the owner is asked.
 * @param {string[]} command the program and its arguments
 */
export async function findCommand([name, ...args], { env = process.env, platform = process.platform } = {}) {
  const windows = platform === 'win32';
  // Windows cannot start a .cmd or .bat without a shell, which would parse the arguments again.
  const names = windows && !/\.(?:exe|com)$/i.test(name) ? [`${name}.exe`, `${name}.com`] : [name];
  const direct = isAbsolute(name) || name.includes('/') || (windows && name.includes('\\'));
  const folders = direct ? [''] : (env.PATH ?? env.Path ?? '').split(delimiter).filter(Boolean);
  for (const folder of folders) for (const file of names) {
    const path = direct ? resolve(file) : join(folder, file);
    if (await runnable(path)) return { name, path, args };
  }
  throw new UsageError(`There is no program ${JSON.stringify(name)} to run${direct ? '' : ' on your PATH'}, so nothing was asked for${windows ? ' (run a .cmd or .bat file as: cmd /c NAME)' : ''}`);
}

/**
 * Run `work` with interruptions held back: stopping between collecting a secret and knowing what
 * became of it would leave a live secret nobody has. The command itself is still told to stop,
 * and `work` sees `interrupted()`.
 */
async function uninterrupted(work) {
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  let child = null; let stopped = false;
  const hold = signal => {
    if (!stopped) note('dba: stopping once it is known whether the secret was stored.');
    stopped = true;
    // Ctrl-C reaches the command from the terminal by itself; the others reach only this process.
    if (signal !== 'SIGINT') child?.kill(signal);
  };
  for (const signal of signals) process.on(signal, hold);
  try { return await work({ interrupted: () => stopped, watch: started => { child = started; } }); } finally { for (const signal of signals) process.off(signal, hold); }
}

/**
 * Run the command with `secret`, exactly and without a line end, on its standard input. Resolves
 * to null when it worked, else to what went wrong in words. Its output goes to the terminal
 * (`json`: to stderr, so that stdout stays JSON).
 */
function runWithSecret({ name, path, args }, secret, { json = false, watch } = {}) {
  return new Promise(done => {
    let undelivered = false;
    let child;
    try { child = spawn(path, args, { stdio: ['pipe', json ? 2 : 'inherit', 'inherit'] }); } catch (error) { done(`${name} could not be started (${error.code ?? 'error'})`); return; }
    watch?.(child);
    child.on('error', error => done(`${name} could not be started (${error.code ?? 'error'})`));
    child.on('close', (code, signal) => {
      if (signal) done(`${name} was stopped by ${signal}`);
      else if (code !== 0) done(`${name} failed with exit status ${code}`);
      else done(undelivered ? `${name} ended without reading the secret` : null);
    });
    child.stdin.on('error', () => { undelivered = true; });
    child.stdin.end(secret);
  });
}

/** What went wrong giving a sealed secret to the command, or null; and how long the secret is. */
async function deliver(receiving, sealed, { waiting, json, interrupted, watch }) {
  const secret = await openSealed(waiting.private_jwk, sealed).catch(() => null);
  if (secret === null) return { failed: 'the secret could not be opened' };
  if (interrupted()) return { failed: `dba was stopped before it started ${receiving.name}` };
  return { failed: await runWithSecret(receiving, secret, { json, watch }), length: secret.length };
}

/**
 * Collect a secret and give it to `receiving` (findCommand's answer), or revoke it when that did
 * not work. Answers the exit status, 0 only when the command took the secret and succeeded.
 * @param {{ name: string, path: string, args: string[] }} receiving
 * @param {{ command: string, what: string, json?: boolean, waiting: { private_jwk: object },
 *   take: () => Promise<{ id: string, sealed: string }>, revoke: (id: string) => Promise<any>, done: () => Promise<void> }} options
 *   take: collects it, once; revoke: stops it; done: drops what was kept for collecting it
 */
export function giveSecret(receiving, { command, what, json, waiting, take, revoke, done }) {
  return uninterrupted(async held => {
    const { id, sealed } = await take();
    note(`Created ${what} ${id}. Giving its secret to ${receiving.name}.`);
    const { failed, length } = await deliver(receiving, sealed, { waiting, json, ...held });
    const kept = failed ? await revoke(id).then(() => null, error => error.message) : null;
    await done();
    if (json) out(JSON.stringify({ id, given_to: receiving.name, ...(failed ? { failed, revoked: kept === null } : { length }) }, null, 2));
    if (!failed) {
      if (!json) out(`${receiving.name} took the secret of ${what} ${id} (${length} characters). dba kept no copy.`);
      return 0;
    }
    note(kept === null ? `dba: ${failed}. Nothing is known to hold the secret, so ${id} was revoked. Fix that and create another.`
      : `dba: ${failed}, and ${id} could NOT be revoked (${kept}). It still works, and nothing is known to hold its secret: run dba ${command} revoke ${id}`);
    return 1;
  });
}

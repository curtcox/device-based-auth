// Finding and stopping processes a test or sample left running (docs/ops/build-guards.md, problem 6).
// Uses `ps`, so it works on macOS and Linux, which is where the tests and samples run.
import { spawnSync } from 'node:child_process';

/** Every live process: pid, parent pid, process group and command. Those already exited (Z) or exiting (E, macOS) are left out. */
export function processes() {
  const result = spawnSync('ps', ['-A', '-o', 'pid=,ppid=,pgid=,stat=,command='], { encoding: 'utf8' });
  if (result.status !== 0) return [];
  return result.stdout.split('\n').map(line => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/)).filter(Boolean)
    .map(([, pid, ppid, pgid, stat, command]) => ({ pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), stat, command }))
    .filter(entry => !/^Z|E/.test(entry.stat) && entry.pid !== result.pid);
}

/** The live processes in process group `pgid` (a child spawned with `detached: true` leads its own group). */
export const groupMembers = pgid => processes().filter(entry => entry.pgid === pgid);

/** The live children of `pid`, other than the `ps` run to find them. */
export const childrenOf = pid => processes().filter(entry => entry.ppid === pid && !/^ps -A -o /.test(entry.command));

/** Signal every process in group `pgid`; a group already gone is not an error. */
export function signalGroup(pgid, signal = 'SIGTERM') {
  try { process.kill(-pgid, signal); return true; } catch { return false; }
}

/**
 * Stop group `pgid`: SIGTERM, then SIGKILL for whatever is left after `graceMs`.
 * Resolves to the processes that were running when it was called.
 */
export async function stopGroup(pgid, { graceMs = 2000 } = {}) {
  const members = groupMembers(pgid);
  if (!members.length) return [];
  signalGroup(pgid, 'SIGTERM');
  const deadline = Date.now() + graceMs;
  while (Date.now() < deadline && groupMembers(pgid).length) await new Promise(resolve => setTimeout(resolve, 100));
  if (groupMembers(pgid).length) signalGroup(pgid, 'SIGKILL');
  return members;
}

/** Waits up to `ms` for `list()` to come back empty; resolves to what is still there. */
export async function settle(list, ms = 2000) {
  const deadline = Date.now() + ms;
  let left = list();
  while (left.length && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 100));
    left = list();
  }
  return left;
}

/** One line per process, for a failure message. */
export const describeProcesses = list => list.map(entry => `  pid ${entry.pid}: ${entry.command.slice(0, 160)}`).join('\n');

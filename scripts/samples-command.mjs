// Runs one command-line docs sample for scripts/run-samples.mjs: approves the enrollment links it
// prints, times it out, and stops whatever it leaves running (^samples-reap).
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { groupMembers, settle, signalGroup, stopGroup, describeProcesses } from './process-tree.mjs';

const APPROVAL_LINK = /\/approve\.html#(enr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)/g;

/**
 * @param {{ root: string, timeoutMs: number, approve: (ticket: string, extra: object) => Promise<unknown> }} options
 * @returns {{ run: (sample: object, env: object) => Promise<{ code: number|null, output: string }>, stop: () => void }}
 */
export function createCommandRunner({ root, timeoutMs, approve }) {
  let running = null;
  /** Run one command-line sample, approving any enrollment link it prints. */
  const run = (sample, env) => new Promise(resolve => {
    const [command, ...args] = sample.command;
    // Its own process group, so whatever it starts can be found and stopped with it.
    const child = spawn(command, args, { cwd: join(root, sample.cwd || '.'), env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    running = child;
    let output = ''; const approved = new Set(); const approvals = [];
    const approveTicket = async ticket => approve(ticket, await sample.approveWith?.(approved.size - 1));
    const watch = data => {
      output += data;
      sample.watch?.(output);
      for (const [, ticket] of output.matchAll(APPROVAL_LINK)) {
        if (approved.has(ticket)) continue;
        approved.add(ticket);
        approvals.push(approveTicket(ticket).catch(error => { output += `\n[harness] approval failed: ${error.message}\n`; }));
      }
    };
    child.stdout.on('data', watch); child.stderr.on('data', watch);
    const timer = setTimeout(() => { output += `\n[harness] timed out after ${timeoutMs / 1000}s\n`; signalGroup(child.pid, 'SIGKILL'); }, timeoutMs);
    let left = [];
    child.on('error', error => { output += `\n[harness] ${error.message}\n`; });
    // A process the sample started and left running keeps the output pipes open, so 'close' would
    // wait for it: on the sample's own exit, stop the rest of its group and fail the sample.
    child.on('exit', async () => {
      left = await settle(() => groupMembers(child.pid), 1000);
      if (left.length) { output += `\n[harness] the sample left processes running:\n${describeProcesses(left)}\n`; await stopGroup(child.pid); }
    });
    child.on('close', async code => {
      clearTimeout(timer); running = null; await Promise.all(approvals);
      resolve({ code: left.length && code === 0 ? 1 : code, output });
    });
  });
  return { run, stop: () => { if (running) signalGroup(running.pid, 'SIGKILL'); } };
}

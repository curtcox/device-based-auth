// Fails a test file that leaves child processes running (^leftover-procs, docs/ops/build-guards.md).
// Each test file runs in its own forked worker, so this worker's children are the file's.
import { afterAll } from 'vitest';
import { childrenOf, describeProcesses, settle } from '../scripts/process-tree.mjs';

// Registered before the file's own hooks, so it runs after them (after hooks run last-registered first).
afterAll(async () => {
  const left = await settle(() => childrenOf(process.pid), 3000);
  if (left.length) {
    for (const entry of left) { try { process.kill(entry.pid, 'SIGKILL'); } catch { /* gone */ } }
    throw new Error(`This test file left child processes running (now killed):\n${describeProcesses(left)}`);
  }
});

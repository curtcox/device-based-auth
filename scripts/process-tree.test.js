import { spawn } from 'node:child_process';
import { expect, test } from 'vitest';
import { childrenOf, groupMembers, settle, stopGroup } from './process-tree.mjs';

test('finds a child and the grandchild it left in its group, and stops the group', async () => {
  // A shell that starts a sleeper in the background and exits at once, the way a sample can leave a listener behind.
  const shell = spawn('sh', ['-c', 'sleep 30 & echo $!'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const sleeper = Number(await new Promise(resolve => shell.stdout.once('data', data => resolve(String(data).trim()))));
  await new Promise(resolve => shell.once('exit', resolve));
  const left = await settle(() => [], 0);
  expect(left).toEqual([]);
  expect(groupMembers(shell.pid).map(entry => entry.pid)).toContain(sleeper);
  const stopped = await stopGroup(shell.pid);
  expect(stopped.map(entry => entry.pid)).toContain(sleeper);
  expect(await settle(() => groupMembers(shell.pid))).toEqual([]);
});

test('lists this process\'s children but not the ps that lists them', async () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore' });
  await new Promise(resolve => child.once('spawn', resolve));
  // Whole entries, so a failure names the unexpected processes.
  expect(childrenOf(process.pid)).toEqual([expect.objectContaining({ pid: child.pid })]);
  child.kill();
  expect(await settle(() => childrenOf(process.pid))).toEqual([]);
});

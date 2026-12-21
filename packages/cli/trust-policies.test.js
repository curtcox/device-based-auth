import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { workloadCommand } from './commands/workload.js';
import { cliDevice } from '../../test-utils/change-requests.js';

// `dba workload policies` from a device (^trust-policy-requests): the owner approves each change.
const cli = cliDevice(['dba:workload:read', 'dba:workload:write']);
const POLICY = { kind: 'github', name: 'publish from main', match: { repository_id: 712345678, repository_owner_id: 1234567, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] };
const run = (positionals, options = {}) => workloadCommand(cli.profile, { options: { wait: '30', ...options }, positionals: ['policies', ...positionals] });
async function file(text) {
  const path = join(await mkdtemp(join(tmpdir(), 'dba-policy-')), 'policy.json');
  await writeFile(path, text);
  return path;
}
/** Run a command that asks, approve what it asked for, and answer its exit status. */
async function approved(asking) {
  await vi.waitFor(async () => expect((await cli.waiting()).filter(c => c.status === 'pending')).toHaveLength(1));
  await cli.approve((await cli.waiting()).find(c => c.status === 'pending'));
  return asking;
}

it('adds a policy from a file, shows it, and removes it', async () => {
  expect(await run(['list'])).toBe(0);
  expect(cli.printed()).toContain('No trust policies');
  expect(await approved(run(['add'], { file: await file(JSON.stringify(POLICY)) }))).toBe(0);
  const [policy] = (await cli.owner('GET', '/api/v1/workload/trust-policies')).body.items;
  expect(cli.printed()).toContain(`dba workload token --policy ${policy.id}`);
  expect(await run(['show', policy.id])).toBe(0);
  expect(cli.printed()).toContain('repository_id: 712345678');
  expect(cli.printed()).toContain('"hashbin:content:write"');
  expect(await run(['list'])).toBe(0);
  expect(await approved(run(['remove', policy.id]))).toBe(0);
  expect((await cli.owner('GET', '/api/v1/workload/trust-policies')).body.items).toEqual([]);
}, 20000);

it('explains a missing or unreadable file and an unknown command', async () => {
  await expect(run(['add'])).rejects.toThrow(/Usage/);
  await expect(run(['add'], { file: await file('{') })).rejects.toThrow(/as JSON/);
  await expect(run(['remove'])).rejects.toThrow(/Usage/);
  await expect(run(['toString'])).rejects.toThrow(/Usage/);
  expect(await workloadCommand(cli.profile, { options: {}, positionals: [] })).toBe(1);
});

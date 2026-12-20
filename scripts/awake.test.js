import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';
import { sleptMs, inhibitor } from './awake.mjs';

test('measures a sleep as wall-clock time the monotonic clock did not see', () => {
  expect(sleptMs(0, 0, 60_000, 2_000)).toBe(58_000);
  expect(sleptMs(0, 0, 2_000, 2_001)).toBe(0);
});

test('holds off sleep with caffeinate on macOS and systemd-inhibit on Linux, never in CI', () => {
  expect(inhibitor({ platform: 'darwin', env: {}, pid: 7, available: () => true })).toEqual(['caffeinate', ['-i', '-w', '7']]);
  expect(inhibitor({ platform: 'linux', env: {}, pid: 7, available: () => true })[0]).toBe('systemd-inhibit');
  expect(inhibitor({ platform: 'darwin', env: { CI: 'true' }, available: () => true })).toBeNull();
  expect(inhibitor({ platform: 'linux', env: {}, available: () => false })).toBeNull();
});

test('passes the command\'s arguments and exit status through', () => {
  const result = spawnSync(process.execPath, ['scripts/awake.mjs', process.execPath, '-e', 'console.log(process.argv.slice(1).join(" ")); process.exit(3)', 'a', '--b'], { encoding: 'utf8' });
  expect(result.stdout.trim()).toBe('a --b');
  expect(result.status).toBe(3);
});

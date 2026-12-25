import { execFileSync } from 'node:child_process';
import { matchesGlob } from 'node:path';
import { expect, it } from 'vitest';
import config from '../vitest.config.js';

it('runs every test file in the repository (one under frontend/ would be published instead)', () => {
  const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '*.test.js'], { encoding: 'utf8' }).trim().split('\n');
  expect(files.length).toBeGreaterThan(100);
  expect(files.filter(f => !config.test.include.some(glob => matchesGlob(f, glob)))).toEqual([]);
});

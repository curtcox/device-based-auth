import { it, expect } from 'vitest';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { SECOND, MINUTE, HOUR, DAY, WEEK, HOUR_SECONDS, DAY_SECONDS } from './time.js';

it('defines the units', () => {
  expect([SECOND, MINUTE, HOUR, DAY, WEEK]).toEqual([1000, 60_000, 3_600_000, 86_400_000, 604_800_000]);
  expect([HOUR_SECONDS, DAY_SECONDS]).toEqual([3600, 86400]);
});

// Until a lint rule takes over (^lint-constants): durations come from time.js, not literals or copies.
it('keeps time units in time.js', () => {
  const files = execSync("git ls-files 'src/*.js'", { encoding: 'utf8' }).trim().split('\n')
    .filter(f => !f.endsWith('.test.js') && !f.startsWith('src/vendor/') && f !== 'src/utils/time.js' && f !== 'src/services/gateway-tools.js');
  const problems = [];
  for (const file of files) {
    readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*(?:export\s+)?const\s+(?:SECOND|MINUTE|HOUR|DAY|WEEK)(?:_MS)?\s*=/.test(line)) problems.push(`${file}:${i + 1} defines its own unit`);
      if (/(?<![\w.])(?:60_?000|3_?600_?000|86_?400_?000)(?![\w.])/.test(line)) problems.push(`${file}:${i + 1} ${line.trim().slice(0, 80)}`);
    });
  }
  expect(problems).toEqual([]);
});

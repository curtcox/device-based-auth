import { it, expect } from 'vitest';
import { SECOND, MINUTE, HOUR, DAY, WEEK, HOUR_SECONDS, DAY_SECONDS } from './time.js';

it('defines the units', () => {
  expect([SECOND, MINUTE, HOUR, DAY, WEEK]).toEqual([1000, 60_000, 3_600_000, 86_400_000, 604_800_000]);
  expect([HOUR_SECONDS, DAY_SECONDS]).toEqual([3600, 86400]);
});
// Literals and copies of these units elsewhere in src/ are refused by ESLint (dba/duration-literal).

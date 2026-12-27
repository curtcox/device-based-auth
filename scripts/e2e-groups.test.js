import { expect, it } from 'vitest';
import { balance, timesIn } from './e2e-groups.mjs';

it('shares the files out by how long they take, each once', () => {
  expect(balance({ a: 10, b: 60, c: 30, d: 25 }, 2)).toEqual([['b'], ['c', 'd', 'a']]);
  expect(balance({ a: 1 }, 4)).toEqual([['a']]);
});

it('reads each file’s time from what Playwright prints', () => {
  const output = [
    '  ✓   1 [chromium] › frontend/tests/pairing.spec.js:138:1 › a computer (with a passkey) approves (1.5s)',
    '  ✘   2 [iphone] › frontend/tests/pairing.spec.js:20:1 › joins (500ms)',
    '  ✓   3 [chromium] › frontend/tests/site.spec.js:5:1 › pages › fit (1.1m)',
    '  3 passed (2.0m)'
  ].join('\n');
  expect(timesIn(output)).toEqual({ 'pairing.spec.js': 2, 'site.spec.js': 66 });
});

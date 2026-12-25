// What the tests of the counted worst cases (src/cost-counts*.test.js) share: a funded account on a
// clock the test moves, a meter on its Durable Objects, and the comparison with src/utils/cost-policy.js.
import { beforeEach, afterEach, expect, vi } from 'vitest';
import { testEnv, call, meter, settleTally } from './env.js';
import { OPERATIONS } from '../src/utils/cost-policy.js';

export const DAY = 86400000;

/** A fresh `env` and meter `m` for each test, with the clock at `t` (assign it to move time). */
export function costHarness() {
  const realNow = Date.now;
  const h = {
    env: null, m: null, t: 0,
    /** Run `op` once to warm up, move to the next day (so the measured run flushes yesterday's aggregate row), measure it. */
    async measured(op) {
      await op();
      h.t += DAY; await settleTally(h.env); h.m.reset();
      const result = await op();
      return { ...h.m.read(), result };
    }
  };
  beforeEach(async () => {
    h.t = Date.UTC(2026, 0, 15, 12); Date.now = () => h.t;
    h.env = await testEnv(); h.m = meter(h.env);
    for (const who of ['alice', 'operator']) await call(h.env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  });
  afterEach(() => { Date.now = realNow; vi.restoreAllMocks(); });
  return h;
}

/** What an operation prepays but does after this request: pruning and compaction deletes, alarm wake-ups, revocation. */
export const later = (doRequests, rowWrites) => ({ doRequests, rowWrites });

/** A request that does several priced things (a decision that opens a gate request) fits their sum. */
export function withinSum(ops, got, after = later(0, 0)) {
  const sum = key => ops.reduce((n, op) => n + OPERATIONS[op][key], 0);
  expect(got.doRequests + after.doRequests, `${ops.join('+')} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(sum('doRequests'));
  expect(got.rowWrites + after.rowWrites, `${ops.join('+')} rows written`).toBeLessThanOrEqual(sum('rowWrites'));
}

/** One operation within its counted worst case. */
export const within = (op, got, after) => withinSum([op], got, after);

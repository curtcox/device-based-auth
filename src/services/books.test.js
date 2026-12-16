import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { testEnv, call, enroll, newDevice } from '../../test-utils/env.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { COST_POLICY } from '../utils/cost-policy.js';
import { buildBooks, reserveTarget } from './books.js';

const FIXED = COST_POLICY.fixedMonthlyMicrodollars;
/** Settle everything now, as each account's alarm does once its settlement is due. */
const settleAll = env => Promise.all([...env.ACCOUNTS.objects.values()].filter(o => o.tallyMeter).map(o => o.tallyMeter.flush(undefined, { all: true })));
const record = (env, report) => rpc(env.SAFETY, 'global', 'record', { report });

describe('GET /api/v1/books', () => {
  it('is public, and empty before anything is recorded', async () => {
    const env = await testEnv();
    const { status, body, headers } = await call(env, 'GET', '/api/v1/books');
    expect(status).toBe(200);
    expect(headers.get('Cache-Control')).toBe('public, max-age=3600');
    expect(body).toMatchObject({ format: 'dba-books/1', operator: 'devicebasedauth.org', months: [], reserve: { held: null } });
  });

  it('counts what tally settled, with nothing about who paid', async () => {
    const env = await testEnv();
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
    const account = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.account;
    await enroll(env, 'alice', await newDevice());
    expect((await call(env, 'GET', '/api/v1/books')).body.months).toEqual([]);
    await settleAll(env);
    const { body } = await call(env, 'GET', '/api/v1/books');
    expect(body.months).toHaveLength(1);
    expect(body.months[0]).toMatchObject({ period: new Date().toISOString().slice(0, 7), revenue_microdollars: price('issue') });
    expect(env.TALLY.revenue).toBe(price('issue'));
    expect(JSON.stringify(body)).not.toContain(account);
  });

  it('adds up measured days once each, and leaves failed measurements out', async () => {
    const env = await testEnv();
    await record(env, { checked_at: 1, day: '2026-11-30', observed_microdollars: 100, brake: false });
    await record(env, { checked_at: 2, day: '2026-12-01', observed_microdollars: 40, brake: false });
    await record(env, { checked_at: 3, day: '2026-12-01', observed_microdollars: 50, brake: false });
    await record(env, { checked_at: 4, brake: true, reason: 'Cloudflare analytics unavailable' });
    const { months } = (await call(env, 'GET', '/api/v1/books')).body;
    expect(months.map(m => [m.period, m.metered_costs_microdollars, m.days_measured])).toEqual([['2026-11', 100, 1], ['2026-12', 50, 1]]);
    expect(months[1]).toMatchObject({ margin: null, surplus_microdollars: -50 - FIXED });
  });

  it('shows the newest twelve months, oldest first', async () => {
    const env = await testEnv();
    for (let m = 1; m <= 14; m++) await record(env, { checked_at: m, day: new Date(Date.UTC(2026, m, 1)).toISOString().slice(0, 10), observed_microdollars: m, brake: false });
    const { months } = (await call(env, 'GET', '/api/v1/books')).body;
    expect(months).toHaveLength(12);
    expect([months[0].period, months.at(-1).period]).toEqual(['2026-04', '2027-03']);
  });
});

it('computes the share kept, surplus and margin in whole micro-dollars', () => {
  const [month] = buildBooks([{ period: '2026-12', revenue_microdollars: 10_000_001, metered_costs_microdollars: 3_000_000, days_measured: 31 }]).months;
  expect(month).toMatchObject({ revenue_kept_microdollars: 9_200_000, surplus_microdollars: 9_200_000 - 3_000_000 - FIXED, margin: 0.57 });
});

it('targets the reserve docs/business/reserve.md describes', () => {
  const empty = reserveTarget(0);
  expect(empty.target_microdollars).toBe(311_040_000);
  expect(reserveTarget(150_000_000).prepaid_obligations_microdollars).toBe(92_000_000);
  const doc = readFileSync(new URL('../../docs/business/reserve.md', import.meta.url), 'utf8');
  expect(doc).toContain(`$${(empty.target_microdollars / 1e6).toFixed(2)}`);
});

it('never fails or delays a settlement because the books are down', async () => {
  const env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  env.SAFETY = { idFromName: () => 'x', get: () => ({ fetch: async () => { throw new Error('down'); } }) };
  await enroll(env, 'alice', await newDevice());
  await settleAll(env);
  expect(env.TALLY.revenue).toBe(price('issue'));
});

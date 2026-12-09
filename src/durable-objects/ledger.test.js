import { it, expect } from 'vitest';
import { MemoryStorage } from '../../test-utils/storage.js';
import { charge, readBalance } from './ledger.js';
import { StatusListDO, SHARD_SIZE } from './status-list-do.js';

const day = iso => Date.parse(iso);

/** An account whose tally lease holds `amount` µ$ (money lives in tally; tally.js). */
async function funded(amount) {
  const storage = new MemoryStorage();
  await storage.put('profile', { account: 'alice' });
  await storage.put('tally:a:alice', { allowance: amount, leased: amount, expires_at: day('2100-01-01T00:00:00Z') });
  return storage;
}
const allowance = async storage => (await storage.transaction(tx => readBalance(tx))).balance_microdollars;

it('never spends past the lease, and says how much more it needs from tally', async () => {
  const storage = await funded(50);
  const refused = storage.transaction(tx => charge(tx, { id: 'c1', kind: 'issue', amount: 75 }));
  await expect(refused).rejects.toMatchObject({ status: 402, details: { needed_microdollars: 25 } });
  await expect(storage.transaction(tx => charge(tx, { id: 'c1', kind: 'issue', amount: 75 }))).rejects.toHaveProperty('lease', { account: 'alice', amount: 75 });
  expect(await allowance(storage)).toBe(50);
});

it('refuses without a lease to renew when the account has no tally account yet', async () => {
  const storage = new MemoryStorage();
  await expect(storage.transaction(tx => charge(tx, { id: 'c1', kind: 'issue', amount: 1 }))).rejects.toMatchObject({ status: 402, details: { needed_microdollars: 1 } });
});

it('charges exactly once per id, against the tally lease', async () => {
  const storage = await funded(100);
  await storage.transaction(tx => charge(tx, { id: 'c1', kind: 'issue', amount: 75 }));
  expect((await storage.transaction(tx => charge(tx, { id: 'c1', kind: 'issue', amount: 75 }))).duplicate).toBe(true);
  expect(await allowance(storage)).toBe(25);
});

it('aggregates small charges and flushes them to one ledger row per kind at day rollover', async () => {
  const storage = await funded(1000);
  for (let i = 0; i < 3; i++) await storage.transaction(tx => charge(tx, { kind: 'decision', amount: 10, aggregate: true }, day('2026-11-17T12:00:00Z')));
  // Aggregated charges write no ledger row until the day rolls over.
  expect((await storage.list({ prefix: 'ledger:' })).size).toBe(0);
  await storage.transaction(tx => charge(tx, { kind: 'read', amount: 5, aggregate: true }, day('2026-11-18T00:00:01Z')));
  const rows = [...(await storage.list({ prefix: 'ledger:' })).values()];
  expect(rows.find(r => r.aggregate)).toMatchObject({ kind: 'decision', count: 3, amount_microdollars: -30, period: '2026-11-17' });
  const state = await storage.transaction(tx => readBalance(tx, day('2026-11-18T00:00:02Z')));
  expect(state.day.aggregates).toEqual({ read: { count: 1, amount: 5 } });
  expect(state.month.spent_microdollars).toBe(35);
});

it('archives the month summary when the month changes', async () => {
  const storage = await funded(1000);
  await storage.transaction(tx => charge(tx, { id: 'a', kind: 'issue', amount: 75 }, day('2026-11-30T23:30:00Z')));
  await storage.transaction(tx => charge(tx, { id: 'b', kind: 'issue', amount: 75 }, day('2026-12-01T00:30:00Z')));
  expect(await storage.get('month:2026-11')).toMatchObject({ spent_microdollars: 75, counts: { issue: 1 } });
  expect((await storage.get('balance')).month).toMatchObject({ period: '2026-12', spent_microdollars: 75 });
});

it('refuses to allocate past the end of a status-list shard', async () => {
  const storage = new MemoryStorage();
  const shard = new StatusListDO({ storage }, {});
  await storage.put('next', SHARD_SIZE - 1); await storage.put('shard', 3);
  expect(await shard.allocate(3)).toEqual({ shard: 3, idx: SHARD_SIZE - 1 });
  await expect(shard.allocate(3)).rejects.toMatchObject({ code: 'shard_full' });
});

it('counts charges per audience in the month summary and keeps them at month rollover', async () => {
  const storage = await funded(1000);
  await storage.transaction(tx => charge(tx, { kind: 'decision', amount: 10, aggregate: true, detail: { audience: 'a.example' } }, day('2026-10-30T01:00:00Z')));
  await storage.transaction(tx => charge(tx, { kind: 'login', amount: 10, aggregate: true, detail: { audience: 'a.example' } }, day('2026-10-31T01:00:00Z')));
  await storage.transaction(tx => charge(tx, { kind: 'read', amount: 5, aggregate: true }, day('2026-10-31T02:00:00Z')));
  await storage.transaction(tx => charge(tx, { kind: 'decision', amount: 10, aggregate: true, detail: { audience: 'a.example' } }, day('2026-11-01T01:00:00Z')));
  expect((await storage.get('month:2026-10')).by_audience).toEqual({ 'a.example': { counts: { decision: 1, login: 1 }, spent_microdollars: 20 } });
  expect((await storage.get('balance')).month.by_audience).toEqual({ 'a.example': { counts: { decision: 1 }, spent_microdollars: 10 } });
});

it('keeps a balance from before tally as pre_tally_balance_microdollars, never as money to spend', async () => {
  const storage = new MemoryStorage();
  await storage.put('profile', { account: 'alice' });
  await storage.put('balance', { balance_microdollars: 5_000_000, day: { period: '2026-12-08', aggregates: {} } });
  const state = await storage.transaction(tx => readBalance(tx, day('2026-12-09T12:00:00Z')));
  expect(state).toMatchObject({ pre_tally_balance_microdollars: 5_000_000, balance_microdollars: 0, spendable_microdollars: 0 });
  // The day rolled over, so the row was saved: the old balance stays recorded, only under its new name.
  expect(await storage.get('balance')).toMatchObject({ pre_tally_balance_microdollars: 5_000_000 });
  expect((await storage.get('balance')).balance_microdollars).toBeUndefined();
  expect((await storage.transaction(tx => readBalance(tx, day('2026-12-10T12:00:00Z')))).pre_tally_balance_microdollars).toBe(5_000_000);
  await expect(storage.transaction(tx => charge(tx, { kind: 'issue', amount: 1 }, day('2026-12-10T12:00:00Z')))).rejects.toMatchObject({ status: 402 });
});

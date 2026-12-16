import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, setFunds } from '../test-utils/env.js';
import { DORMANT_AFTER_MS, DORMANT_NOTICE_MS, VISIT_INTERVAL_MS } from './durable-objects/account/dormancy.js';

const DAY = 86400000;
const T0 = Date.now();
const ID = 'user_idle';
const NOTICE_DUE = T0 + DORMANT_AFTER_MS - DORMANT_NOTICE_MS;
const SES = { EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', EMAIL_FROM: 'security@devicebasedauth.org', SES_ACCESS_KEY_ID: 'AKIA', SES_SECRET_ACCESS_KEY: 'secret' };

let env; let account; let mail;
const visit = (now, id = ID) => env.ACCOUNTS.get(id).op_init({ account: id, session: 'sess' }, now);
const profile = () => account.storage.get('profile');
const keys = async () => [...(await account.storage.list({})).keys()];

async function start(overrides = {}) {
  mail = [];
  env = await testEnv({ DORMANT_CLOSURE: 'on', ...SES, EMAIL_FETCH: async (_url, init) => { mail.push(JSON.parse(init.body)); return Response.json({}); }, ...overrides });
  account = env.ACCOUNTS.get(ID);
  await account.op_init({ account: ID, session: 'sess', email: 'idle@example.com' }, T0);
}
/** Notice at its due time, then the check at which the account would close. */
async function runToClose() {
  const closeAt = await account.checkDormancy(NOTICE_DUE);
  expect((await profile()).dormant_notice_at).toBe(NOTICE_DUE);
  return account.checkDormancy(closeAt);
}

beforeEach(() => start());

describe('dormant accounts (D8)', () => {
  it('does nothing at all while switched off', async () => {
    await start({ DORMANT_CLOSURE: undefined });
    expect(await profile()).not.toHaveProperty('last_seen_at');
    expect(account.storage.alarm).toBeNull();
    expect(await account.checkDormancy(T0 + 5 * 365 * DAY)).toBeNull();
    expect(await profile()).toMatchObject({ account: ID, email: 'idle@example.com' });
  });

  it('gives 30 days\' notice by free email, then closes after 12 months, keeping revoked devices', async () => {
    await account.storage.put('device:gone', { id: 'gone', revoked_at: T0, created_at: T0 });
    await account.storage.put('device:old', { id: 'old', created_at: T0 });
    await account.storage.put('cred:c1', { cid: 'c1', device_id: 'old', created_at: T0, exp: Math.floor(T0 / 1000) - 60 });
    expect(await account.checkDormancy(NOTICE_DUE - 1)).toBe(NOTICE_DUE);
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    expect(closeAt).toBe(T0 + DORMANT_AFTER_MS);
    await account.deliverEmail(NOTICE_DUE);
    expect(mail).toHaveLength(1);
    expect(JSON.stringify(mail[0])).toContain(new Date(closeAt).toISOString().slice(0, 10));
    expect(await account.checkDormancy(closeAt - 1)).toBe(closeAt);
    expect(await account.checkDormancy(closeAt)).toBeNull();
    expect(await keys()).toEqual(['device:gone', 'profile']);
    expect(await profile()).toEqual({ account: ID, created_at: T0, closed_at: closeAt });
    expect(await account.checkDormancy(closeAt + 365 * DAY)).toBeNull();
  });

  it('opens again, empty, when its owner signs in', async () => {
    await runToClose();
    const back = T0 + DORMANT_AFTER_MS + DAY;
    await visit(back);
    expect(await profile()).toEqual({ account: ID, created_at: T0, last_seen_at: back });
  });

  it('a visit after the notice cancels it, however recent the last recorded one', async () => {
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    await visit(NOTICE_DUE + DAY);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
    expect(await account.checkDormancy(closeAt)).toBe(NOTICE_DUE + DAY + DORMANT_AFTER_MS - DORMANT_NOTICE_MS);
  });

  it('writes a visit at most once a month', async () => {
    await visit(T0 + VISIT_INTERVAL_MS - 1);
    expect((await profile()).last_seen_at).toBe(T0);
    await visit(T0 + VISIT_INTERVAL_MS);
    expect((await profile()).last_seen_at).toBe(T0 + VISIT_INTERVAL_MS);
  });

  it('starts the 12 months when turned on, for an account that never recorded a visit', async () => {
    await account.storage.put('profile', { account: ID, created_at: T0 - 900 * DAY });
    expect(await account.checkDormancy(T0)).toBe(NOTICE_DUE);
    expect((await profile()).last_seen_at).toBe(T0);
  });

  const exp = Math.floor((T0 + 900 * DAY) / 1000);
  it.each([
    ['a live credential', 'cred:c', { cid: 'c', device_id: 'd', created_at: T0, exp }],
    ['an active API key', 'key:k', { id: 'k' }],
    ['an unused enrollment token', 'etok:t', { uses: 0, max_uses: 1, expires_at: T0 + 900 * DAY }],
    ['a gate', 'gate:g', { id: 'g' }],
    ['sign-in gates', 'signin_gates', { dashboard: 'g' }],
    ['an undelivered revocation', 'outbox:c', {}],
    ['unsettled spending', 'tally:s:x', { id: 'x' }],
    ['a balance from before tally', 'balance', { pre_tally_balance_microdollars: 5 }],
    ['a deposit from before tally', 'ledger:2026-11-25T00:00:00.000Z:d', { amount_microdollars: 5000000 }],
    ['a kind of record nobody has judged', 'newthing:1', {}],
  ])('stays open for %s', async (_what, key, row) => {
    await account.storage.put(key, row);
    expect(await account.checkDormancy(NOTICE_DUE)).toBeGreaterThan(NOTICE_DUE);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
  });

  it('stays open when something appears between the notice and the closing', async () => {
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    await account.storage.put('gate:g', { id: 'g' });
    expect(await account.checkDormancy(closeAt)).toBeGreaterThan(closeAt);
    expect(await profile()).not.toHaveProperty('closed_at');
  });

  it('stays open with an allowance, an unreachable tally, or an audience of its own', async () => {
    await setFunds(env, ID, 1);
    await account.checkDormancy(NOTICE_DUE);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
    await setFunds(env, ID, 0); env.TALLY.down = true;
    await account.checkDormancy(NOTICE_DUE);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
    env.TALLY.down = false;
    await env.REGISTRY.get('global').storage.put('aud:mine.example', { name: 'mine.example', namespace: 'mine', owner: ID });
    await account.checkDormancy(NOTICE_DUE);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
  });

  it('never closes an account made by paying, a linked one, or the operator', async () => {
    for (const changed of [{ account: 'acct_PAID' }, { linked_to: 'acct_PAID' }]) {
      await account.storage.put('profile', { account: ID, created_at: T0, last_seen_at: T0, ...changed });
      expect(await account.checkDormancy(NOTICE_DUE)).toBeNull();
    }
    await start({ OPERATOR_ACCOUNT: ID });
    expect(await account.checkDormancy(NOTICE_DUE)).toBeNull();
  });

  it('runs from the account\'s own alarm, which wakes it again to close', async () => {
    await account.storage.put('profile', { account: ID, created_at: 1, last_seen_at: Date.now() - DORMANT_AFTER_MS });
    account.storage.alarm = null;
    await account.alarm();
    const noticed = (await profile()).dormant_notice_at;
    expect(noticed).toBeGreaterThan(0);
    expect(account.storage.alarm).toBeLessThanOrEqual(noticed + DORMANT_NOTICE_MS);
    await account.storage.put('profile', { ...(await profile()), dormant_notice_at: noticed - DORMANT_NOTICE_MS });
    await account.alarm();
    expect(await profile()).toHaveProperty('closed_at');
    expect(await keys()).toEqual(['profile']);
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, setFunds, call, newDevice } from '../test-utils/env.js';
import { asDevice } from '../test-utils/signup.js';
import { emailHash } from './auth/tokens.js';
import { recoveryHash } from './durable-objects/account/sign-in.js';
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

  it('never closes the record of a sign-in that never opened an account, the operator, or an id of another kind', async () => {
    for (const changed of [{ linked_to: 'acct_PAID', never_opened: true }, { account: 'someone' }]) {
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

describe('dormant accounts made by paying (^dormant-signup-accounts)', () => {
  const PAID = 'acct_PAID';
  const CODE = 'abcd-efgh-jkmn';
  const registry = (op, args) => env.REGISTRY.get('global').fetch(new Request('https://do/', { method: 'POST', body: JSON.stringify({ op, ...args }) })).then(r => r.json());
  beforeEach(async () => {
    account = env.ACCOUNTS.get(PAID);
    await account.storage.put('profile', { account: PAID, created_at: T0, created_via: 'signup', signup: { id: 's', jkt: 'j' }, last_seen_at: T0 });
  });
  const noticed = async () => !!(await profile()).dormant_notice_at;

  it('closes once tally says it holds no money at all', async () => {
    await runToClose();
    expect(await profile()).toEqual({ account: PAID, created_at: T0, created_via: 'signup', closed_at: T0 + DORMANT_AFTER_MS });
    expect(await keys()).toEqual(['profile']);
  });

  it('stays open while it holds money in tally outside the DBA allowance, up to the last check', async () => {
    env.TALLY.setBalance(PAID, 1);
    expect(await account.checkDormancy(NOTICE_DUE)).toBeGreaterThan(NOTICE_DUE);
    expect(await noticed()).toBe(false);
    env.TALLY.setBalance(PAID, 0);
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    expect(await noticed()).toBe(true);
    env.TALLY.setBalance(PAID, 1);
    expect(await account.checkDormancy(closeAt)).toBeGreaterThan(closeAt);
    expect(await profile()).not.toHaveProperty('closed_at');
  });

  it('stays open when tally does not say', async () => {
    env.TALLY.saysHoldsMoney = false;
    await account.checkDormancy(NOTICE_DUE);
    expect(await noticed()).toBe(false);
  });

  it('can be opened again with an unused recovery code', async () => {
    await account.storage.put('recovery', { hashes: [await recoveryHash(CODE)], created_at: T0 });
    await runToClose();
    expect(await keys()).toEqual(['profile', 'recovery']);
    const phone = await newDevice();
    const recovered = await call(env, 'POST', '/api/v1/recover', { body: { account: PAID, via: 'code', code: CODE, request: await phone.enrollRequest({ device: { name: 'Phone', kind: 'browser' } }) } });
    expect(recovered.body).toMatchObject({ status: 'recovered', account: PAID });
    const opened = await asDevice(env, phone, recovered.body.credential)('GET', '/api/v1/account');
    expect(opened.body).toMatchObject({ account: PAID, created_via: 'signup', balance_microdollars: 0 });
    expect(await profile()).not.toHaveProperty('closed_at');
  });

  it('still opens for its linked Clerk sign-in', async () => {
    await account.storage.put('profile', { ...(await profile()), clerk_sub: 'user_linked' });
    await runToClose();
    await account.op_init({ account: PAID, session: 'sess', link_sub: 'user_linked' }, T0 + DORMANT_AFTER_MS + DAY);
    expect(await profile()).toMatchObject({ account: PAID, sign_ins: [{ sub: 'user_linked' }] });
    expect(await profile()).not.toHaveProperty('closed_at');
  });

  it('releases its verified address for another account, trying again if that fails', async () => {
    const hash = await emailHash('paid@example.com');
    await registry('email-claim', { hash, account: PAID });
    await account.storage.put('profile', { ...(await profile()), email: 'paid@example.com', email_source: 'verified' });
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    const object = env.REGISTRY.get('global'); const { fetch } = object;
    object.fetch = request => request.clone().json().then(({ op }) => op === 'email-release' ? new Response('{}', { status: 500 }) : fetch.call(object, request));
    const again = await account.checkDormancy(closeAt);
    expect(again).toBeGreaterThan(closeAt);
    expect(JSON.stringify(await profile())).not.toContain('paid@example.com');
    object.fetch = fetch;
    expect(await account.checkDormancy(again)).toBeNull();
    expect(await registry('email-get', { hash })).toEqual({ account: null });
    expect(await profile()).not.toHaveProperty('release_email');
  });
});

describe('dormant accounts whose own sign-in no longer opens them (^md-moved-dormant)', () => {
  const MOVED = { linked_to: 'acct_PAID', sign_in_moved: true };
  const CODE = 'abcd-efgh-jkmn';
  const make = async extra => account.storage.put('profile', { ...(await profile()), ...extra });
  const recover = async () => {
    const phone = await newDevice();
    return (await call(env, 'POST', '/api/v1/recover', { body: { account: ID, via: 'code', code: CODE, request: await phone.enrollRequest({ device: { name: 'Phone', kind: 'browser' } }) } })).body;
  };

  it('closes one whose sign-in was moved, and remembers where to', async () => {
    await make(MOVED);
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    await account.deliverEmail(NOTICE_DUE);
    // Signing in would open the other account, so the notice says what does work.
    expect(JSON.stringify(mail)).toContain(`${ID} has no balance`);
    expect(JSON.stringify(mail)).toContain('unlinking its Google or GitHub sign-in on the Account page of acct_PAID');
    await account.checkDormancy(closeAt);
    expect(await profile()).toEqual({ account: ID, created_at: T0, closed_at: closeAt, ...MOVED });
    expect(await keys()).toEqual(['profile']);
  });

  it('opens again, empty, once the sign-in is unlinked from the other account and used here', async () => {
    await make(MOVED);
    await runToClose();
    const back = T0 + DORMANT_AFTER_MS + DAY;
    await account.op_clerk_unmark_linked({ from: 'acct_PAID' }, back);
    await visit(back);
    expect(await profile()).toEqual({ account: ID, created_at: T0, last_seen_at: back });
  });

  it('still tells the other account when the sign-in is deleted at Clerk', async () => {
    await make(MOVED);
    await runToClose();
    expect(await account.op_clerk_gone({ sub: ID }, T0 + DORMANT_AFTER_MS + DAY)).toEqual({ linked_to: 'acct_PAID' });
  });

  it.each([['moved', MOVED], ['deleted', { sign_in_gone: true }]])('with its sign-in %s, stays open while it holds any money, and keeps recovery codes', async (_what, extra) => {
    await make(extra);
    await account.storage.put('recovery', { hashes: [await recoveryHash(CODE)], created_at: T0 });
    env.TALLY.setBalance(ID, 1);
    expect(await account.checkDormancy(NOTICE_DUE)).toBeGreaterThan(NOTICE_DUE);
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
    env.TALLY.setBalance(ID, 0);
    await runToClose();
    expect(await keys()).toEqual(['profile', 'recovery']);
    expect(await recover()).toMatchObject({ status: 'recovered', account: ID });
    expect(await profile()).toMatchObject(extra);
    expect(await profile()).not.toHaveProperty('closed_at');
  });

  it('counts moving the sign-in as a visit, which cancels a notice', async () => {
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    const moved = NOTICE_DUE + DAY;
    await account.op_clerk_mark_linked({ account: ID, linked_to: 'acct_PAID', leaving: true, empty: true }, moved);
    expect(await profile()).toMatchObject({ ...MOVED, last_seen_at: moved });
    expect(await profile()).not.toHaveProperty('dormant_notice_at');
    expect(await account.checkDormancy(closeAt)).toBe(moved + DORMANT_AFTER_MS - DORMANT_NOTICE_MS);
  });

  it('does not close when the sign-in is moved between the last check and the closing', async () => {
    const closeAt = await account.checkDormancy(NOTICE_DUE);
    const checked = await profile();
    await make({ linked_to: 'acct_PAID' });
    expect(await account.closeDormant(checked, closeAt)).toBe(false);
    expect(await profile()).not.toHaveProperty('closed_at');
  });
});

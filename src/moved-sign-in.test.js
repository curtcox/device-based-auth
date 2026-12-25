import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { call, newDevice, enroll, setFunds } from '../test-utils/env.js';
import { clerkFreeEnv, signUp, asDevice } from '../test-utils/signup.js';
import { rpc } from './utils/rpc.js';

// A Google or GitHub sign-in that already has a used account of its own is moved to another account
// (^md-link-used-signin, done/link_used_signin.md): only the sign-in moves.

const MINUTE = 60000;
const OLD = 'user_old';
const session = (extra = {}) => btoa(JSON.stringify({ sub: OLD, sid: 'sess_old', fva: [1, -1], ...extra }));

let env; let account; let as; let clerkAnswer; let mail; let t; const realNow = Date.now;
/** The sign-in, as Clerk's session of the account it opens. */
const signedIn = extra => (method, path, body, headers) => call(env, method, path, { auth: `Bearer ${session(extra)}`, body, headers });
const inOld = signedIn();
/** `from`: the address it comes from, as Cloudflare says it. */
const move = (leave, extra, from) => as('POST', '/api/v1/account/clerk-link', { ...(from ? { headers: { 'CF-Connecting-IP': from }, cf: { country: 'US' } } : {}), body: { session_token: session(extra), ...(leave === undefined ? {} : { leave }) } });
const audit = async by => (await by('GET', '/api/v1/audit')).body.items.map(e => e.type);
const auditOf = async id => [...(await env.ACCOUNTS.get(id).storage.list({ prefix: 'audit:' })).values()].map(e => e.type);
const linkedTo = async () => (await env.ACCOUNTS.get(OLD).storage.get('profile')).linked_to;
const here = async () => (await as('GET', '/api/v1/account/clerk-link')).body.items.map(s => s.id);

beforeEach(async () => {
  t = realNow(); Date.now = () => t; mail = [];
  const free = await clerkFreeEnv({ EMAIL_PROVIDER: 'ses', SES_REGION: 'us-east-1', EMAIL_FROM: 'security@devicebasedauth.org', SES_ACCESS_KEY_ID: 'AKIA', SES_SECRET_ACCESS_KEY: 'secret', EMAIL_FETCH: async (_url, init) => { mail.push(JSON.parse(init.body)); return Response.json({}); } });
  ({ env } = free);
  const laptop = await newDevice();
  const signed = await signUp(env, free.tally, laptop);
  ({ account } = signed);
  as = asDevice(env, laptop, signed.credential);
  clerkAnswer = () => Response.json({});
  Object.assign(env, { CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async token => JSON.parse(atob(token)), CLERK_FETCH: async () => clerkAnswer() });
  // The other account: opened by the sign-in, with money and one device's credential.
  await inOld('POST', '/api/v1/account');
  await setFunds(env, OLD, 5_000_000);
  await enroll(env, `Bearer ${session()}`, await newDevice());
});
afterEach(() => { Date.now = realNow; });
const giveWayIn = () => inOld('POST', '/api/v1/settings/recovery-codes');

describe('moving a sign-in that has an account of its own', () => {
  it('says what stays there first, and then moves only the sign-in', async () => {
    await giveWayIn();
    env.ENVIRONMENT = 'local'; // without a domain proof
    const site = await inOld('POST', '/api/v1/audiences', { name: 'old.example', namespace: 'old', catalog: [{ action: 'old:read', description: 'Read' }] });
    expect(site.status, JSON.stringify(site.body)).toBe(200);
    env.ENVIRONMENT = 'production';
    const before = (await inOld('GET', '/api/v1/account')).body.balance_microdollars;
    const asked = await move();
    expect(asked).toMatchObject({ status: 409, body: { code: 'clerk_user_has_account', other_account: {
      account: OLD, balance_microdollars: before, devices: 1, keys: 0, sites: { count: 1, names: ['old.example'] },
      ways_in: { sign_ins: 0, dashboard_devices: 0, recovery_codes: 10, recovery_gates: 0, verified_email: false } } } });
    // Asking changed nothing.
    expect([await here(), await linkedTo()]).toEqual([[], undefined]);
    expect((await move(false)).body.code).toBe('clerk_user_has_account');

    expect((await move(true)).body).toMatchObject({ linked: true, left: OLD });
    expect(await here()).toEqual([OLD]);
    // Clerk's next session names the account; the other account is as it was.
    expect((await signedIn({ dba_account: account })('GET', '/api/v1/whoami')).body.account).toBe(account);
    expect((await rpc(env.ACCOUNTS, OLD, 'account', {})).balance_microdollars).toBe(before);
    expect((await rpc(env.ACCOUNTS, OLD, 'list-credentials', {})).items.filter(c => !c.revoked_at)).toHaveLength(1);
    expect(await audit(as)).toContain('account.clerk_linked');
    expect(await auditOf(OLD)).toContain('account.sign_in_moved');
  });

  it('is refused while the sign-in is the only way into an account that holds something', async () => {
    const refused = await move(true);
    expect(refused).toMatchObject({ status: 409, body: { code: 'other_account_needs_way_in', other_account: { account: OLD, devices: 1 } } });
    expect([await here(), await linkedTo()]).toEqual([[], undefined]);
    // The account itself refuses too, if its last way in went away in between.
    await expect(rpc(env.ACCOUNTS, OLD, 'clerk-mark-linked', { account: OLD, linked_to: account, leaving: true })).rejects.toMatchObject({ code: 'other_account_needs_way_in' });
    expect(await linkedTo()).toBeUndefined();
  });

  it('needs no other way into an account where nothing matters any more', async () => {
    const [device] = (await inOld('GET', '/api/v1/devices')).body.items;
    await inOld('POST', `/api/v1/devices/${device.id}/revoke`);
    await setFunds(env, OLD, 0);
    expect((await move()).body).toMatchObject({ code: 'clerk_user_has_account', other_account: { balance_microdollars: 0, devices: 0 } });
    expect((await move(true)).body.linked).toBe(true);
  });

  it('needs the sign-in itself to be recent, and this account confirmed', async () => {
    await giveWayIn();
    for (const fva of [[11, -1], undefined]) expect(await move(true, { fva })).toMatchObject({ status: 403, body: { code: 'old_sign_in' } });
    expect((await move(true, { fva: [11, -1] })).body.other_account).toBeUndefined();
    t += 11 * MINUTE;
    expect((await move(true)).body.code).toBe('reverification_required');
    expect(await linkedTo()).toBeUndefined();
  });

  it("does not get round the other account's dashboard gate or network rule, and tells nothing about it", async () => {
    await giveWayIn();
    const { storage } = env.ACCOUNTS.get(OLD);
    await storage.put('signin_gates', { default: null, audiences: {}, dashboard: [{ any: ['gate_x'], timeout_s: 300 }] });
    const refused = await move(true);
    expect(refused).toMatchObject({ status: 403, body: { code: 'other_account_gated', account: OLD } });
    expect(refused.body.other_account).toBeUndefined();
    // This very session passed the gate there: it counts here too. Another one does not.
    await storage.put('dashsess:sid:sess_old', { until: t + MINUTE });
    expect((await move()).body.code).toBe('clerk_user_has_account');
    expect((await move(true, { sid: 'sess_2' })).body.code).toBe('other_account_gated');
    await storage.put('signin_gates', { default: null, audiences: {}, dashboard: null, net: { dashboard: { client: { addresses: { cidrs: ['198.51.100.0/24'] } } } } });
    expect((await move(true, {}, '203.0.113.9')).body.code).toBe('other_account_gated');
    expect((await move(true, {}, '198.51.100.7')).body).toMatchObject({ linked: true });
  });

  it('tells both accounts, and gives the sign-in back when it is unlinked', async () => {
    await giveWayIn();
    await rpc(env.ACCOUNTS, OLD, 'init', { account: OLD, email: 'old@example.com', existing: true });
    await move(true);
    const sent = () => JSON.stringify([...env.ACCOUNTS.get(OLD).storage.rows].filter(([key]) => key.startsWith('mailq:'))) + JSON.stringify(mail);
    expect(sent()).toContain('Your sign-in now opens another account');
    expect((await rpc(env.ACCOUNTS, OLD, 'clerk-sign-ins', {}))).toEqual({ items: [], moved_to: account });
    // A third account cannot take it from here.
    const third = await newDevice();
    const signed = await signUp(env, env.TALLY, third);
    expect((await asDevice(env, third, signed.credential)('POST', '/api/v1/account/clerk-link', { body: { session_token: session(), leave: true } })).body.code).toBe('clerk_user_linked');

    expect((await as('DELETE', `/api/v1/account/clerk-link/${OLD}`)).body).toMatchObject({ linked: false, unlinked: OLD });
    expect((await inOld('GET', '/api/v1/whoami')).body.account).toBe(OLD);
    expect((await inOld('GET', '/api/v1/account/clerk-link')).body).toMatchObject({ items: [{ id: OLD, own: true }] });
    expect(await auditOf(OLD)).toContain('account.sign_in_returned');
    expect(sent()).toContain('Your sign-in opens this account again');
  });

  it('can be finished after Clerk failed, without asking again', async () => {
    await giveWayIn();
    clerkAnswer = () => new Response('{}', { status: 500 });
    expect((await move(true)).body.code).toBe('clerk_unavailable');
    clerkAnswer = () => Response.json({});
    expect((await move()).body.linked).toBe(true);
    expect((await auditOf(OLD)).filter(type => type === 'account.sign_in_moved')).toHaveLength(1);
  });

  it('refuses a leave that is not true or false', async () => { expect((await move('yes')).body.code).toBe('invalid_request'); });
});

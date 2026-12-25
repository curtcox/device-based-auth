import { beforeEach, describe, expect, it } from 'vitest';
import { call, enroll, newDevice, setFunds, testEnv } from '../test-utils/env.js';
import { asDevice, clerkFreeEnv, signUp } from '../test-utils/signup.js';
import { HOUR } from './utils/time.js';

// `DBA-Account` names the one account a request is for (todo/right_account.md `^ra-server`): a
// caller that opens another is refused before that account is opened, asked or charged.

const WEBHOOK_KEY = new Uint8Array(24).fill(9);
/** A stand-in Clerk session token (the test verifier decodes base64 JSON claims). */
const bearer = (sub, extra = {}) => `Bearer ${btoa(JSON.stringify({ sub, sid: `sess_${sub}`, fva: [1, -1], ...extra }))}`;
const clerkUser = (id, email, status = 'verified') => ({ id, primary_email_address_id: 'e1', email_addresses: email ? [{ id: 'e1', email_address: email, verification: { status } }] : [], public_metadata: {} });
const mismatch = (expected, account) => ({ status: 409, body: { code: 'account_mismatch', expected_account: expected, account } });
const named = account => ({ 'DBA-Account': account });

let clerkAsked; let clerkAnswer;
const withClerk = env => {
  clerkAsked = []; clerkAnswer = id => Response.json(clerkUser(id, `${id}@example.com`));
  return Object.assign(env, {
    CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async token => JSON.parse(atob(token)), CLERK_WEBHOOK_SECRET: `whsec_${btoa(String.fromCharCode(...WEBHOOK_KEY))}`,
    CLERK_FETCH: async (url, init = {}) => { if (init.method === 'PATCH') return new Response('{}'); const id = url.split('/').at(-1); clerkAsked.push(id); return clerkAnswer(id); }
  });
};

/** Send a Clerk webhook, signed as Svix signs them. */
async function webhook(env, type, data) {
  const payload = JSON.stringify({ type, object: 'event', data }); const id = `msg_${crypto.randomUUID()}`; const ts = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey('raw', WEBHOOK_KEY, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${payload}`)))));
  return call(env, 'POST', '/webhooks/clerk', { body: payload, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } });
}

/** What the account's object has stored; undefined when nothing ever reached it. */
const stored = (env, account) => env.ACCOUNTS.objects.get(account)?.storage.data;
const open = (env, auth, headers) => call(env, 'POST', '/api/v1/account', { auth, headers });
const securityEmail = async (env, auth) => (await call(env, 'GET', '/api/v1/account', { auth })).body.security_email_address;

describe('DBA-Account holds a request to one account', () => {
  let env;
  beforeEach(async () => { env = withClerk(await testEnv()); });

  it('refuses a local, a Google or GitHub and a linked sign-in before the account they open hears of it', async () => {
    for (const [auth, account] of [['stray', 'stray'], [bearer('user_stray'), 'user_stray'], [bearer('user_x', { dba_account: 'acct_LINKED' }), 'acct_LINKED']]) {
      expect(await call(env, 'GET', '/api/v1/account', { auth, headers: named('alice') })).toMatchObject(mismatch('alice', account));
      expect(env.ACCOUNTS.objects.has(account)).toBe(false);
    }
    expect(env.ACCOUNTS.objects.has('alice')).toBe(false);
    expect(clerkAsked).toEqual([]);
  });

  it('refuses a device credential, an API key and a connected app of another account', async () => {
    await setFunds(env, 'bob', 1_000_000);
    const device = await newDevice();
    const { credential } = (await enroll(env, 'bob', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body;
    const key = `ApiKey ${(await call(env, 'POST', '/api/v1/keys', { auth: 'bob', body: { name: 'k', scopes: ['credentials:read'] } })).body.secret}`;
    const before = env.ACCOUNTS.objects.get('bob').requests;
    expect(await call(env, 'GET', '/api/v1/account', { headers: { ...await device.headers('GET', '/api/v1/account', credential), ...named('alice') } })).toMatchObject(mismatch('alice', 'bob'));
    expect(await call(env, 'GET', '/api/v1/credentials', { auth: key, headers: named('alice') })).toMatchObject(mismatch('alice', 'bob'));
    expect(env.ACCOUNTS.objects.get('bob').requests).toBe(before);
    expect((await call(env, 'GET', '/api/v1/credentials', { auth: key, headers: named('bob') })).status).toBe(200);
    expect((await asDevice(env, device, credential)('GET', '/api/v1/account', { headers: named('bob') })).body.account).toBe('bob');
  });

  it('lets the account named in, answers alike for one that does not exist, and refuses what is not an id', async () => {
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice', headers: named('alice') })).body.account).toBe('alice');
    expect(await call(env, 'GET', '/api/v1/account', { auth: 'alice', headers: named('nobody-has-this') })).toMatchObject(mismatch('nobody-has-this', 'alice'));
    expect(await call(env, 'GET', '/api/v1/account', { auth: 'alice', headers: named('alice, bob') })).toMatchObject({ status: 400, body: { code: 'invalid_account' } });
  });

  it('opens the linked account for the sign-in linked to it, and only that one', async () => {
    const free = await clerkFreeEnv();
    const laptop = await newDevice();
    const { account, credential } = await signUp(free.env, free.tally, laptop);
    withClerk(free.env);
    await asDevice(free.env, laptop, credential)('POST', '/api/v1/account/clerk-link', { body: { session_token: bearer('user_new').slice(7) } });
    const auth = bearer('user_new', { dba_account: account });
    expect((await call(free.env, 'GET', '/api/v1/account', { auth, headers: named(account) })).body.account).toBe(account);
    expect(await call(free.env, 'GET', '/api/v1/account', { auth, headers: named('user_new') })).toMatchObject(mismatch('user_new', account));
  });
});

describe("Clerk's webhook opens no account; asking for one does", () => {
  let env; const realNow = Date.now;
  beforeEach(async () => { env = withClerk(await testEnv()); return () => { Date.now = realNow; }; });

  it('refuses a sign-in without an account everywhere else, and stores nothing', async () => {
    const auth = bearer('user_n');
    for (const [method, path] of [['GET', '/api/v1/whoami'], ['GET', '/api/v1/account'], ['POST', '/api/v1/keys'], ['POST', '/oauth/authorize']])
      expect(await call(env, method, path, { auth, ...(method === 'POST' ? { body: {} } : {}) }), path).toMatchObject({ status: 409, body: { code: 'account_not_opened', account: 'user_n' } });
    // Nor for a request meant for another account.
    expect(await open(env, auth, named('alice'))).toMatchObject(mismatch('alice', 'user_n'));
    expect(stored(env, 'user_n')?.size ?? 0).toBe(0);
    expect(clerkAsked).toEqual([]);
    expect((await open(env, auth)).body).toMatchObject({ account: 'user_n', opened: true });
    expect((await open(env, auth)).body).toMatchObject({ account: 'user_n', opened: false });
    expect((await call(env, 'GET', '/api/v1/whoami', { auth })).body.account).toBe('user_n');
  });

  it('stores nothing for a new user, then opens the account with the address Clerk verified', async () => {
    expect((await webhook(env, 'user.created', clerkUser('user_n', 'n@example.com'))).body).toMatchObject({ received: true });
    expect(stored(env, 'user_n')?.size ?? 0).toBe(0);
    clerkAnswer = id => Response.json(clerkUser(id, 'now@example.com'));
    await open(env, bearer('user_n'));
    expect(await securityEmail(env, bearer('user_n'))).toBe('now@example.com');
    // Asked once; from then on the webhook tells.
    await call(env, 'GET', '/api/v1/account', { auth: bearer('user_n') });
    expect(clerkAsked).toEqual(['user_n']);
    await webhook(env, 'user.updated', clerkUser('user_n', 'later@example.com'));
    expect(await securityEmail(env, bearer('user_n'))).toBe('later@example.com');
  });

  it('takes no address Clerk has not verified, and does not ask again', async () => {
    let t = realNow(); Date.now = () => t;
    clerkAnswer = id => Response.json(clerkUser(id, 'n@example.com', 'unverified'));
    await open(env, bearer('user_n'));
    expect(await securityEmail(env, bearer('user_n'))).toBeNull();
    t += 2 * HOUR;
    await call(env, 'GET', '/api/v1/account', { auth: bearer('user_n') });
    expect(clerkAsked).toEqual(['user_n']);
  });

  it('signs in while Clerk does not answer, and asks again an hour later until it has', async () => {
    let t = realNow(); Date.now = () => t;
    clerkAnswer = () => new Response('down', { status: 503 });
    await open(env, bearer('user_n'));
    expect(await securityEmail(env, bearer('user_n'))).toBeNull();
    expect(await securityEmail(env, bearer('user_n'))).toBeNull();
    expect(clerkAsked).toHaveLength(1);
    clerkAnswer = id => Response.json(clerkUser(id, 'n@example.com'));
    t += HOUR;
    expect(await securityEmail(env, bearer('user_n'))).toBe('n@example.com');
    t += 2 * HOUR;
    await call(env, 'GET', '/api/v1/account', { auth: bearer('user_n') });
    expect(clerkAsked).toHaveLength(2);
  });
});

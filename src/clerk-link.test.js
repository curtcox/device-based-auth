import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { call, newDevice, enroll, setFunds } from '../test-utils/env.js';
import { clerkFreeEnv, signUp, asDevice } from '../test-utils/signup.js';
import { rpc } from './utils/rpc.js';
import { inspectCredential } from '../packages/verify/src/index.js';
import { hotp } from './services/totp.js';

// Paid accounts without Clerk, phase A6 (done/clerk_free_accounts.md §3.6, task B9): an account
// made without Clerk adds a password (Clerk) sign-in and can drop it again; a Clerk account keeps
// working with only its devices after its Clerk user is deleted.

const MINUTE = 60000;
const unbase32 = text => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const out = []; for (const c of text) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); };
const WEBHOOK_KEY = new Uint8Array(24).fill(9);
const WEBHOOK_SECRET = `whsec_${btoa(String.fromCharCode(...WEBHOOK_KEY))}`;
/** A stand-in Clerk session token (the test verifier decodes base64 JSON claims). */
const session = (sub, extra = {}) => btoa(JSON.stringify({ sub, sid: `sess_${sub}`, fva: [1, -1], ...extra }));
const bearer = (sub, extra) => `Bearer ${session(sub, extra)}`;

let env; let tally; let clerkCalls; let clerkAnswer; const realNow = Date.now; let t;
let account; let credential; let laptop; let as;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  ({ env, tally } = await clerkFreeEnv());
  laptop = await newDevice();
  ({ account, credential } = await signUp(env, tally, laptop));
  as = asDevice(env, laptop, credential);
  // Later the operator turns on password sign-in (Clerk).
  clerkCalls = []; clerkAnswer = () => new Response('{}', { status: 200 });
  Object.assign(env, { CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async token => JSON.parse(atob(token)), CLERK_WEBHOOK_SECRET: WEBHOOK_SECRET, CLERK_FETCH: async (url, init) => { clerkCalls.push({ url, method: init.method, auth: init.headers.Authorization, body: JSON.parse(init.body) }); return clerkAnswer(); } });
});
afterEach(() => { Date.now = realNow; });

/** Send a Clerk webhook, signed as Svix signs them. */
async function webhook(event, { secret = WEBHOOK_KEY } = {}) {
  const payload = JSON.stringify(event); const id = `msg_${crypto.randomUUID()}`; const ts = String(Math.floor(Date.now() / 1000));
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${id}.${ts}.${payload}`)))));
  return call(env, 'POST', '/webhooks/clerk', { body: payload, headers: { 'svix-id': id, 'svix-timestamp': ts, 'svix-signature': `v1,${sig}` } });
}
const userEvent = (type, id, { email, linked } = {}) => ({ type, object: 'event', data: { id, primary_email_address_id: 'e1', email_addresses: email ? [{ id: 'e1', email_address: email, verification: { status: 'verified' } }] : [], public_metadata: linked ? { dba_account: linked } : {} } });

const link = (sub = 'user_new', extra) => as('POST', '/api/v1/account/clerk-link', { body: { session_token: session(sub, extra) } });

describe('linking a password sign-in to an account made without Clerk (B9, phase A6)', () => {
  it('lets the linked Clerk user open the account', async () => {
    expect((await as('GET', '/api/v1/account')).body).toMatchObject({ created_via: 'signup', clerk_linked: false });
    expect((await link()).body).toMatchObject({ linked: true });
    expect(clerkCalls).toEqual([{ url: 'https://api.clerk.com/v1/users/user_new/metadata', method: 'PATCH', auth: 'Bearer sk_test', body: { public_metadata: { dba_account: account } } }]);
    // Clerk now puts dba_account in that user's session token.
    const clerk = bearer('user_new', { dba_account: account });
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: clerk })).body).toMatchObject({ account });
    expect((await call(env, 'POST', '/api/v1/keys', { auth: clerk, body: { name: 'k', scopes: ['credentials:read'] } })).status).toBe(200);
    expect((await as('GET', '/api/v1/account')).body.clerk_linked).toBe(true);
    expect((await as('GET', '/api/v1/audit')).body.items.map(e => e.type)).toContain('account.clerk_linked');
  });

  it('lets a device confirm it is you with a fresh sign-in to the same account, and no other', async () => {
    await link();
    t += 30 * MINUTE;
    const confirm = (sub, extra) => as('POST', '/api/v1/session/reverify', { body: { session_token: session(sub, extra) } });
    const makeKey = async () => (await as('POST', '/api/v1/keys', { body: { name: 'k', scopes: ['credentials:read'] } })).status;
    expect((await as('GET', '/api/v1/session/confirmation')).body).toMatchObject({ status: 'sign_in_here', sign_in: true, gates: [] });
    // Another person's sign-in, one whose claim the account does not name back, and an old one.
    expect((await confirm('user_x')).body.code).toBe('other_account_sign_in');
    expect((await confirm('user_x', { dba_account: account })).body.code).toBe('other_account_sign_in');
    expect((await confirm('user_new', { dba_account: account, fva: [30, -1] })).body.code).toBe('reverification_required');
    expect((await confirm('user_new', { dba_account: account, fva: undefined })).body.code).toBe('reverification_required');
    expect(await makeKey()).toBe(403);
    // It lasts ten minutes from the sign-in (four minutes ago), not from now.
    expect((await confirm('user_new', { dba_account: account, fva: [4, -1] })).body).toMatchObject({ status: 'reverified', until: t + 6 * MINUTE });
    expect(await makeKey()).toBe(200);
    expect((await as('GET', '/api/v1/audit')).body.items.map(e => e.type)).toContain('session.reverified');
    t += 7 * MINUTE;
    expect(await makeKey()).toBe(403);
  });

  it('does not let a sign-in stand in for the gate a dashboard sign-in needs', async () => {
    await link();
    const created = (await as('POST', '/api/v1/gates', { body: { kind: 'totp', label: 'Phone' } })).body;
    const code = await hotp(unbase32(created.setup.secret), Math.floor(t / 30000));
    expect((await as('POST', `/api/v1/gates/${created.id}/activate`, { body: { code } })).body.state).toBe('active');
    const gate = created.id;
    expect((await as('POST', '/api/v1/settings/recovery-codes')).status).toBe(200);
    expect((await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: bearer('user_new', { dba_account: account }), body: { dashboard: [{ any: [gate], timeout_s: 300 }] } })).status).toBe(200);
    t += 30 * MINUTE;
    // The gate holds this device too, until it answers.
    expect((await as('POST', '/api/v1/session/reverify', { body: { session_token: session('user_new', { dba_account: account }) } })).body.code).toBe('sign_in_gate_required');
    // And the account itself refuses, also to a device the gate let through.
    expect((await rpc(env.ACCOUNTS, account, 'confirmation-status', { device_id: null })).sign_in_gated).toBe(true);
    const { cid } = inspectCredential(credential).payload;
    await expect(rpc(env.ACCOUNTS, account, 'session-confirm-sign-in', { account, cid, sub: 'user_new', signed_in_at: t })).rejects.toMatchObject({ code: 'sign_in_needs_gate' });
  });

  it('refuses a sign-in that opens another account, has its own, or comes without a recent sign-in', async () => {
    expect((await link('user_x', { dba_account: 'acct_ANOTHER0000000000000000000' })).body.code).toBe('clerk_user_linked');
    await rpc(env.ACCOUNTS, 'user_old', 'init', { account: 'user_old' });
    await setFunds(env, 'user_old', 1_000_000);
    expect((await link('user_old')).body.code).toBe('other_account_needs_way_in');
    // An empty account the new user's first sign-in opened is fine.
    await rpc(env.ACCOUNTS, 'user_fresh', 'init', { account: 'user_fresh', email: 'fresh@example.com' });
    expect((await link('user_fresh')).body.linked).toBe(true);
    expect(clerkCalls).toHaveLength(1);
    t += 11 * MINUTE;
    expect((await link('user_fresh')).body.code).toBe('reverification_required');
  });

  it('can be linked again after Clerk failed to take the change', async () => {
    clerkAnswer = () => new Response('{}', { status: 500 });
    expect((await link()).body.code).toBe('clerk_unavailable');
    clerkAnswer = () => new Response('{}', { status: 200 });
    expect((await link()).body.linked).toBe(true);
  });

  it('refuses a dba_account claim the account does not name back, and creates nothing', async () => {
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_evil', { dba_account: account }) })).body.code).toBe('invalid_auth');
    const ghost = 'acct_GHOST0000000000000000000000';
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_evil', { dba_account: ghost }) })).body.code).toBe('invalid_auth');
    expect(env.ACCOUNTS.get(ghost).storage.rows.size).toBe(0);
    // Without the claim a Clerk user opens only their own account.
    expect((await call(env, 'POST', '/api/v1/account', { auth: bearer('user_evil') })).body).toMatchObject({ account: 'user_evil', opened: true });
  });

  it('unlinks only when another way in remains', async () => {
    await link();
    const clerk = bearer('user_new', { dba_account: account });
    const devices = (await call(env, 'GET', '/api/v1/devices', { auth: clerk })).body.items;
    await call(env, 'POST', `/api/v1/devices/${devices[0].id}/revoke`, { auth: clerk });
    expect((await call(env, 'DELETE', '/api/v1/account/clerk-link', { auth: clerk })).body.code).toBe('no_other_way_in');
    expect((await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: clerk })).status).toBe(200);
    expect((await call(env, 'DELETE', '/api/v1/account/clerk-link', { auth: clerk })).body).toMatchObject({ linked: false });
    expect(clerkCalls.at(-1)).toMatchObject({ url: 'https://api.clerk.com/v1/users/user_new/metadata', body: { public_metadata: { dba_account: null } } });
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: clerk })).body.code).toBe('invalid_auth');
  });

  it('leaves a sign-in without an account when it is unlinked, as it was before', async () => {
    await link();
    // Clerk's old token does not name the account yet: it opens no second one by itself.
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_new') })).body.code).toBe('account_not_opened');
    await as('POST', '/api/v1/settings/recovery-codes');
    expect((await as('DELETE', '/api/v1/account/clerk-link')).body).toMatchObject({ linked: false });
    expect(env.ACCOUNTS.get('user_new').storage.rows.size).toBe(0);
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_new') })).body.code).toBe('account_not_opened');
  });

  it('lets an unlinked sign-in be linked to another account', async () => {
    await link();
    expect((await as('POST', '/api/v1/settings/recovery-codes')).status).toBe(200);
    expect((await as('DELETE', '/api/v1/account/clerk-link')).body).toMatchObject({ linked: false });
    const other = await newDevice();
    const signed = await signUp(env, tally, other);
    const asOther = asDevice(env, other, signed.credential);
    expect((await asOther('POST', '/api/v1/account/clerk-link', { body: { session_token: session('user_new') } })).body).toMatchObject({ linked: true });
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_new', { dba_account: signed.account }) })).body.account).toBe(signed.account);
    // The first account no longer opens with it.
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_new', { dba_account: account }) })).body.code).toBe('invalid_auth');
  });
});

describe('several sign-ins on one account (^md-several-signins)', () => {
  const PROFILES = { user_g: { email: 'me@gmail.com', external_accounts: [{ provider: 'oauth_google', email_address: 'me@gmail.com' }] }, user_h: { email: 'me@work.example', external_accounts: [{ provider: 'oauth_github', username: 'me-hub', email_address: 'me@work.example' }] } };
  const opens = async (sub, to = account) => (await call(env, 'GET', '/api/v1/whoami', { auth: bearer(sub, { dba_account: to }) })).body.account;
  const list = async (by = as) => (await by('GET', '/api/v1/account/clerk-link')).body.items;
  const unlink = (id, by = as) => by('DELETE', `/api/v1/account/clerk-link${id ? `/${id}` : ''}`);
  const address = async () => (await as('GET', '/api/v1/account')).body.security_email_address;
  beforeEach(() => {
    env.CLERK_FETCH = async (url, init = {}) => {
      const sub = url.split('/users/')[1].split('/')[0];
      return Response.json(init.method === 'PATCH' ? {} : userEvent('x', sub, PROFILES[sub]).data && { ...userEvent('x', sub, PROFILES[sub]).data, external_accounts: PROFILES[sub]?.external_accounts });
    };
  });

  it('each opens the account, is listed by what its owner knows it by, and is unlinked by itself', async () => {
    await link('user_g'); t += 1000; await link('user_h'); await link('user_h');
    expect([await opens('user_g'), await opens('user_h')]).toEqual([account, account]);
    expect(await list()).toEqual([
      { id: 'user_g', own: false, linked_at: t - 1000, accounts: [{ provider: 'google', name: 'me@gmail.com' }] },
      { id: 'user_h', own: false, linked_at: t, accounts: [{ provider: 'github', name: 'me-hub' }] }]);
    expect((await unlink()).body.code).toBe('sign_in_required');
    expect((await unlink('user_x')).body.code).toBe('not_linked');
    expect((await unlink('user_g')).body).toMatchObject({ linked: true, unlinked: 'user_g' });
    expect([await opens('user_g'), await opens('user_h')]).toEqual([undefined, account]);
    // Freed, it can be linked again.
    expect((await link('user_g')).body.linked).toBe(true);
    // Clerk does not answer: they are still listed.
    env.CLERK_FETCH = async () => new Response('down', { status: 503 });
    expect((await list()).map(s => s.accounts)).toEqual([null, null]);
  });

  it('keeps the last way in, whichever it is', async () => {
    await link('user_g'); await link('user_h');
    const clerk = (method, path) => call(env, method, path, { auth: bearer('user_g', { dba_account: account }) });
    const [device] = (await clerk('GET', '/api/v1/devices')).body.items;
    await clerk('POST', `/api/v1/devices/${device.id}/revoke`);
    expect((await unlink('user_h', clerk)).body.linked).toBe(true);
    expect((await unlink('user_g', clerk)).body.code).toBe('no_other_way_in');
    expect(await opens('user_g')).toBe(account);
  });

  it('holds five at most, and needs a recent sign-in to add or remove one', async () => {
    for (let i = 0; i < 5; i++) expect((await link(`user_${i}`)).body.linked).toBe(true);
    expect((await link('user_6')).body.code).toBe('too_many_sign_ins');
    t += 11 * MINUTE;
    expect((await unlink('user_1')).body.code).toBe('reverification_required');
  });

  it('does not let one sign-in replace the address that came with another, and moves on when that one goes', async () => {
    await link('user_g'); await link('user_h');
    const tell = (sub, email = PROFILES[sub].email) => webhook(userEvent('user.updated', sub, { email, linked: account }));
    await tell('user_g'); await tell('user_h');
    expect(await address()).toBe('me@gmail.com');
    await tell('user_g', 'new@gmail.com');
    expect(await address()).toBe('new@gmail.com');
    await unlink('user_h');
    expect(await address()).toBe('new@gmail.com');
    await link('user_h'); await unlink('user_g');
    expect(await address()).toBe('me@work.example');
    await webhook(userEvent('user.deleted', 'user_h'));
    expect(await address()).toBeNull();
    expect(await list()).toEqual([]);
  });

  it('an account that began with Google adds GitHub, and keeps its own sign-in', async () => {
    const own = (method, path, options) => call(env, method, path, { auth: bearer('user_g'), ...options });
    await own('POST', '/api/v1/account');
    expect((await own('POST', '/api/v1/account/clerk-link', { body: { session_token: session('user_h') } })).body.linked).toBe(true);
    expect(await opens('user_h', 'user_g')).toBe('user_g');
    expect((await list(own)).map(s => [s.id, s.own])).toEqual([['user_g', true], ['user_h', false]]);
    expect((await unlink('user_g', own)).body.code).toBe('not_linked');
    // Its own sign-in is closed at Clerk: the other one is then all there is, and stays.
    await webhook(userEvent('user.deleted', 'user_g'));
    const github = (method, path) => call(env, method, path, { auth: bearer('user_h', { dba_account: 'user_g' }) });
    expect((await list(github)).map(s => s.id)).toEqual(['user_h']);
    expect((await unlink('user_h', github)).body.code).toBe('no_other_way_in');
  });

  it('reads the one sign-in an older account had', async () => {
    await link('user_g');
    const data = env.ACCOUNTS.get(account).storage.rows;
    const { sign_ins: _new, ...profile } = data.get('profile');
    data.set('profile', { ...profile, clerk_sub: 'user_g' });
    expect(await opens('user_g')).toBe(account);
    await link('user_h');
    expect((await list()).map(s => s.id)).toEqual(['user_g', 'user_h']);
    expect((await unlink('user_g')).body.linked).toBe(true);
    expect(await opens('user_g')).toBeUndefined();
  });
});

describe('Clerk webhooks and linked or Clerk-free accounts', () => {
  it('sends the linked user\'s address to the linked account, and forgets it when Clerk deletes the user', async () => {
    await link();
    expect((await webhook(userEvent('user.updated', 'user_new', { email: 'new@example.com', linked: account }))).body).toMatchObject({ received: true });
    expect((await as('GET', '/api/v1/account')).body).toMatchObject({ security_email_address: 'new@example.com', security_email_source: 'clerk' });
    expect((await webhook(userEvent('user.deleted', 'user_new'))).status).toBe(200);
    const after = (await as('GET', '/api/v1/account')).body;
    expect(after).toMatchObject({ account, security_email_address: null, clerk_linked: false });
    expect(after.balance_microdollars).toBeGreaterThan(0);
    expect((await call(env, 'GET', '/api/v1/whoami', { auth: bearer('user_new', { dba_account: account }) })).body.code).toBe('invalid_auth');
    expect((await as('GET', '/api/v1/audit')).body.items.map(e => e.type)).toContain('account.clerk_removed');
  });

  it('ignores a link the account no longer names back, and refuses an unsigned event', async () => {
    expect((await webhook(userEvent('user.updated', 'user_stale', { email: 'x@example.com', linked: account }))).body).toMatchObject({ received: true, ignored: 'stale link' });
    expect((await as('GET', '/api/v1/account')).body.security_email_address).toBeNull();
    expect((await webhook(userEvent('user.created', 'user_y'), { secret: new Uint8Array(24).fill(1) })).body.code).toBe('invalid_signature');
  });

  it('keeps a Clerk account working with only its devices after its Clerk user is deleted', async () => {
    await webhook(userEvent('user.created', 'user_c', { email: 'c@example.com' }));
    await call(env, 'POST', '/api/v1/account', { auth: bearer('user_c') });
    await setFunds(env, 'user_c', 1_000_000);
    const phone = await newDevice();
    const credential = (await enroll(env, bearer('user_c'), phone, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body.credential;
    await webhook(userEvent('user.deleted', 'user_c'));
    const asPhone = asDevice(env, phone, credential);
    expect((await asPhone('GET', '/api/v1/account')).body).toMatchObject({ account: 'user_c', security_email_address: null });
    expect((await asPhone('GET', '/api/v1/account')).body.balance_microdollars).toBeGreaterThan(0);
  });
});

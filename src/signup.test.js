import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, ORIGIN } from '../test-utils/env.js';
import { clerkFreeEnv, startSignup, completeSignup, asDevice as asDeviceIn } from '../test-utils/signup.js';
import { createProof, inspectCredential } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { TERMS_VERSION } from './api/signup.js';

// Paid accounts without Clerk, phase A1 (done/clerk_free_accounts.md §3.2, task B9): a device
// pays the first money through tally (tally T14), which moves it into the new account's DBA
// allowance, and the device completes its sign-up to get a dashboard credential. Everything here
// runs as production with every CLERK_* variable unset, against the fake tally.

let env; let tally;
beforeEach(async () => { ({ env, tally } = await clerkFreeEnv()); });

const start = (device, options) => startSignup(env, device, options);
const complete = (device, ticket, { key = device } = {}) => completeSignup(env, key, ticket);
const asDevice = (device, credential) => asDeviceIn(env, device, credential);

describe('sign-up by paying, without Clerk (B9, phase A1)', () => {
  it('creates, funds and signs in an account with only a device and a card', async () => {
    const device = await newDevice();
    const started = await start(device);
    expect(started.status).toBe(200);
    const { account, ticket, url, signup_id: signupId } = started.body;
    expect(account).toMatch(/^acct_[0-9A-Z]{26}$/);
    expect(url).toBe('https://checkout.stripe.com/c/pay/cs_test_1');
    expect(started.body).toMatchObject({ credit_cents: 2000, total_cents: 2091, interval: 3 });
    // tally opens the payment for the reserved account; nothing is stored in DBA yet.
    const [opened] = tally.signups;
    expect(opened).toMatchObject({ account, credit_microdollars: 2000 * 10000, key: `dba-signup-${signupId}`, return_url: expect.stringContaining('/signup.html#paid') });
    expect(env.ACCOUNTS.objects.size).toBe(0);

    // Before the payment arrives the device is told to wait, and still nothing is stored.
    expect((await complete(device, ticket)).body).toMatchObject({ status: 'pending', account, interval: 3 });
    expect([...env.ACCOUNTS.objects.values()].map(o => o.storage.rows.size)).toEqual([0]);

    // tally's webhook funds the new account's DBA allowance; completing creates the account.
    tally.paySignup(opened);
    const done = await complete(device, ticket);
    expect(done.body).toMatchObject({ status: 'complete', account, cost_microdollars: price('issue') });
    const credential = done.body.credential;
    const { payload } = inspectCredential(credential);
    expect(payload).toMatchObject({ acct: account, cnf: { jkt: device.jkt }, grants: [{ actions: ['dba:session'] }], device: { name: 'Laptop browser' } });

    // The device now runs the account: who am I, balance, a credential for another site.
    const as = asDevice(device, credential);
    expect((await as('GET', '/api/v1/whoami')).body).toMatchObject({ account });
    expect((await as('GET', '/api/v1/account')).body).toMatchObject({ account, balance_microdollars: 2000 * 10000 - price('issue') });
    const other = await newDevice();
    const issued = await as('POST', '/api/v1/credentials', { body: { public_jwk: other.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } });
    expect(issued.status).toBe(200);
    expect(inspectCredential(issued.body.credential).payload.acct).toBe(account);
    // And adds more at tally like any other account; DBA's old checkout route says where to go
    // (410 with a typed code through its deprecation window, ^checkout-410).
    const topup = (await as('GET', '/api/v1/account')).body.topup_url;
    expect(topup).toMatch(/service=dba/);
    const gone = await as('POST', '/api/v1/payments/checkout', { body: { credit_cents: 1000 } });
    expect(gone.status).toBe(410);
    expect(gone.body).toMatchObject({ code: 'checkout_moved', topup_url: topup, removed_on: '2026-12-09', gone_until: '2027-12-09' });
    // Anyone may ask, signed in or not.
    expect((await call(env, 'POST', '/api/v1/payments/checkout', { body: {} })).status).toBe(410);
  });

  it('returns the same credential when asked again, and charges once', async () => {
    const device = await newDevice();
    const { ticket } = (await start(device)).body;
    tally.paySignup();
    tally.paySignup(); // A redelivered webhook; nothing changes.
    const first = await complete(device, ticket);
    const again = await complete(device, ticket);
    expect(again.body.credential).toBe(first.body.credential);
    expect(again.body.cost_microdollars).toBe(0);
    const as = asDevice(device, first.body.credential);
    expect((await as('GET', '/api/v1/account')).body.balance_microdollars).toBe(2000 * 10000 - price('issue'));
  });

  it('quotes without a request, and checks the deposit and the terms', async () => {
    const quote = await call(env, 'POST', '/api/v1/signup?dry_run=1', { body: { credit_cents: 500 } });
    expect(quote.body).toMatchObject({ dry_run: true, credit_cents: 500, total_cents: 546 });
    expect(quote.body).toMatchObject({ card_cost_cents: 46, topup_fee_cents: 0 });
    const device = await newDevice();
    expect((await start(device, { credit: 499 })).body.code).toBe('invalid_deposit');
    expect((await start(device, { credit: 2500 })).body.code).toBe('deposit_cap');
    expect((await start(device, { accept: false })).body.code).toBe('terms_required');
    expect((await call(env, 'POST', '/api/v1/signup', { body: { request: 'not-a-jws', credit_cents: 500, accept_terms: true } })).body.code).toBe('invalid_request');
    delete env.LAUNCH_APPROVED;
    expect((await start(device)).body.code).toBe('launch_pending');
    expect(tally.signups).toHaveLength(0);
  });

  it("includes tally's top-up fee once tally charges one, and never guesses", async () => {
    const dry = credit => call(env, 'POST', '/api/v1/signup?dry_run=1', { body: { credit_cents: credit } });
    tally.topup.topup_fee = { per_mille: 50, maximum_microdollars: 5_000_000 };
    const expected = { credit_cents: 2000, card_cost_cents: 94, topup_fee_cents: 100, total_cents: 2194 };
    expect((await dry(2000)).body).toMatchObject(expected);
    expect((await start(await newDevice())).body).toMatchObject(expected);
    expect((await dry(500)).body).toMatchObject({ card_cost_cents: 47, topup_fee_cents: 25, total_cents: 572 });
    tally.down = true;
    expect(await dry(500)).toMatchObject({ status: 503, body: { code: 'payments_unavailable' } });
  });

  it('makes a dashboard device whatever the request asked for', async () => {
    const device = await newDevice();
    const { ticket } = (await start(device, { payload: { aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } })).body;
    tally.paySignup();
    const { payload } = inspectCredential((await complete(device, ticket)).body.credential);
    expect(payload.aud).toEqual(['devicebasedauth.org']);
    expect(payload.grants).toEqual([{ actions: ['dba:session'] }]);
    const profile = env.ACCOUNTS.objects.get(payload.acct).storage.rows.get('profile');
    expect(profile.terms_version).toBe(TERMS_VERSION);
    expect(profile.terms_accepted_at).toBeGreaterThan(0);
  });

  it('publishes finalized Terms and Privacy pages naming the LLC and current terms version (L11, D8, B9 O6)', () => {
    const terms = readFileSync(new URL('../frontend/terms.html', import.meta.url), 'utf8');
    const privacy = readFileSync(new URL('../frontend/privacy.html', import.meta.url), 'utf8');
    for (const [name, html] of [['terms.html', terms], ['privacy.html', privacy]]) {
      expect(html, name).toContain('CONCURRENT VIRTUAL ENTERPRISES LLC');
      expect(html, name).toContain('curtcox@gmail.com');
      expect(html, name).not.toMatch(/DRAFT|\[LEGAL REVIEW|\[LEGAL ENTITY NAME\]|\[POSTAL ADDRESS\]|\[OWNER APPROVAL DATE\]/);
    }
    expect(terms).toContain(TERMS_VERSION);
  });

  it('completes only for the key that signed up, with a real ticket', async () => {
    const device = await newDevice();
    const { ticket } = (await start(device)).body;
    tally.paySignup();
    const thief = await newDevice();
    expect((await complete(device, ticket, { key: thief })).body.code).toBe('key_mismatch');
    expect((await call(env, 'POST', '/api/v1/signup/complete', { body: { ticket } })).body.code).toBe('proof_required');
    expect((await complete(device, `${ticket}x`)).body.code).toBe('invalid_signup');
    // A proof bound to another ticket does not carry over.
    const path = '/api/v1/signup/complete';
    const wrongAth = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url: `${ORIGIN}${path}`, credential: 'another' });
    expect((await call(env, 'POST', path, { body: { ticket }, headers: { DPoP: wrongAth } })).body.code).toBe('invalid_proof');
  });

  it('completes only once its own allowance is funded', async () => {
    const device = await newDevice();
    const { ticket } = (await start(device)).body;
    expect((await complete(device, ticket)).body.status).toBe('pending');
    // Money in tally for some other account does not complete this one.
    tally.fund('acct_SOMEONE_ELSE', 5_000_000);
    expect((await complete(device, ticket)).body.status).toBe('pending');
    tally.paySignup();
    expect((await complete(device, ticket)).body.status).toBe('complete');
  });
});

describe('local development sign-up', () => {
  it('lets the dev route stand in for tally\'s payment in local mode only', async () => {
    const local = await testEnv();
    const device = await newDevice();
    const started = await call(local, 'POST', '/api/v1/signup', { body: { request: await device.enrollRequest({ device: { name: 'cli' } }), credit_cents: 500, accept_terms: true } });
    expect((await call(local, 'POST', '/api/v1/dev/signup-paid', { body: { ticket: started.body.ticket } })).body).toMatchObject({ status: 'paid', account: started.body.account });
    expect(local.TALLY.hold(started.body.account)).toBe(500 * 10000);
    expect((await call(env, 'POST', '/api/v1/dev/signup-paid', { body: { ticket: started.body.ticket } })).status).toBe(404);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { newDevice, call, testEnv, ORIGIN } from '../test-utils/env.js';
import { softAuthenticator } from '../test-utils/authenticator.js';
import { clerkFreeEnv, signUp, asDevice } from '../test-utils/signup.js';

// What approving needs, said before the decision (^confirm-status, ^approve-readiness), for both
// kinds of account: Google or GitHub (a Clerk session) and DBA alone (a device that paid).

const MINUTE = 60000; const HOUR = 60 * MINUTE;
const ADMIN = [{ actions: ['dba:audiences:write'] }];
const PLAIN = [{ actions: ['hashbin:content:write'] }];
const realNow = Date.now; let t;
beforeEach(() => { t = realNow(); Date.now = () => t; });
afterEach(() => { Date.now = realNow; });

async function ticket(env, grants, extra = {}) {
  const device = await newDevice();
  const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: grants === PLAIN ? ['hashbin.org'] : ['devicebasedauth.org'], grants, device: { name: 'Box' }, ...extra }) } });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  return start.body.request;
}

describe('DBA alone', () => {
  let env; let as; let laptop;
  beforeEach(async () => {
    const made = await clerkFreeEnv(); env = made.env;
    laptop = await newDevice();
    const { credential } = await signUp(env, made.tally, laptop);
    as = asDevice(env, laptop, credential);
  });
  const status = async () => (await as('GET', '/api/v1/session/confirmation')).body;
  const ready = async (request, edits = {}) => (await as('POST', '/api/v1/enrollments/readiness', { body: { request, ...edits } })).body;
  const approve = (request, edits = {}) => as('POST', '/api/v1/enrollments/approve', { body: { request, ...edits } });

  it('is confirmed for ten minutes after paying, then says nothing can confirm it', async () => {
    const signedUp = t;
    expect(await status()).toMatchObject({ status: 'confirmed', gates: [], ways: { google_or_github: false, recovery_codes_left: 0, recovery_email: null } });
    expect((await status()).confirmed_until).toBeLessThanOrEqual(signedUp + 10 * MINUTE);
    t += 11 * MINUTE;
    expect(await status()).toMatchObject({ status: 'add_passkey', confirmed_until: null, first_passkey: null });
  });

  it('follows a first passkey from waiting to a gate that can be asked, and asks nobody', async () => {
    t += 11 * MINUTE;
    const created = (await as('POST', '/api/v1/gates', { body: { kind: 'webauthn', label: 'Account passkey', delayed: true } })).body;
    const key = await softAuthenticator();
    await as('POST', `/api/v1/gates/${created.id}/activate`, { body: { registration: await key.register(created.setup.public_key, ORIGIN) } });
    expect(await status()).toMatchObject({ status: 'waiting', gates: [], first_passkey: { gate: created.id, active_at: t + 72 * HOUR } });
    t += 72 * HOUR;
    await env.ACCOUNTS.get(env.ACCOUNTS.idFromName((await status()).account)).alarm();
    expect(await status()).toMatchObject({ status: 'ask_gate', gates: [{ id: created.id, kind: 'webauthn', label: 'Account passkey' }], first_passkey: null });
    expect((await as('GET', '/api/v1/gate-requests')).body.items).toEqual([]);
  });

  it('names recovery codes as a way in from another browser', async () => {
    await as('POST', '/api/v1/settings/recovery-codes', { body: {} });
    t += 11 * MINUTE;
    expect(await status()).toMatchObject({ status: 'other_browser', ways: { recovery_codes_left: 10 } });
  });

  it('agrees with approval for every request, edits included', async () => {
    t += 11 * MINUTE;
    const day = { lifetime_seconds: 24 * 3600 };
    for (const [grants, edits, needsIt] of [
      [ADMIN, {}, true], [PLAIN, {}, false], [[{ actions: ['dba:credentials:read'] }], {}, true],
      [[{ actions: ['dba:credentials:read'] }], day, false], [ADMIN, day, true], [[{ actions: ['dba:*'] }], day, true]
    ]) {
      const request = await ticket(env, grants);
      const said = await ready(request, edits);
      expect(said.needs.some(n => n.need === 'confirmation'), JSON.stringify([grants, edits])).toBe(needsIt);
      expect(said.ready).toBe(!needsIt);
      const answered = await approve(request, edits);
      expect(answered.body.code === 'reverification_required', JSON.stringify(answered.body)).toBe(needsIt);
      if (!needsIt) expect(answered.status).toBe(200);
    }
  });

  it('refuses to describe a request that was decided', async () => {
    const request = await ticket(env, PLAIN);
    await approve(request);
    expect(await ready(request)).toMatchObject({ code: 'already_decided' });
  });
});

describe('Google or GitHub', () => {
  let env;
  beforeEach(async () => {
    env = await testEnv({ ENVIRONMENT: 'production', CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async token => JSON.parse(atob(token)) });
  });
  const session = (user, age) => `Bearer ${btoa(JSON.stringify({ sub: user, sid: `sess_${user}`, fva: [age, -1] }))}`;

  it('is confirmed by signing in, and afterwards by signing in again, never by a wait', async () => {
    const status = async age => (await call(env, 'GET', '/api/v1/session/confirmation', { headers: { Authorization: session('user_g', age) } })).body;
    await call(env, 'POST', '/api/v1/account', { headers: { Authorization: session('user_g', 3) } });
    expect(await status(3)).toMatchObject({ status: 'confirmed', confirmed_until: t + 7 * MINUTE, ways: { google_or_github: true } });
    expect(await status(30)).toMatchObject({ status: 'sign_in_again', confirmed_until: null });
  });
});

describe('what else approving needs', () => {
  it('names missing credit and another requested account', async () => {
    const env = await testEnv();
    const ask = (request, user) => call(env, 'POST', '/api/v1/enrollments/readiness', { auth: user, body: { request } });
    const request = await ticket(env, PLAIN);
    const poor = (await ask(request, 'poor')).body;
    expect(poor).toMatchObject({ ready: false, account: 'poor', needs: [{ need: 'credit', short_microdollars: poor.price_microdollars }], confirmation: null });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'poor', body: { amount_microdollars: 1_000_000 } });
    expect((await ask(request, 'poor')).body).toMatchObject({ ready: true, needs: [], balance_microdollars: 1_000_000 });
  });

  it('names the account a request is meant for', async () => {
    const env = await testEnv();
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'mallory', body: { amount_microdollars: 1_000_000 } });
    const request = await ticket(env, PLAIN, { requested_by: 'https://cronly.org', requested_account: 'alice', revocation_observers: ['cronly.org'] });
    expect((await call(env, 'POST', '/api/v1/enrollments/readiness', { auth: 'mallory', body: { request } })).body).toMatchObject({ ready: false, account: 'mallory', needs: [{ need: 'account', account: 'alice' }] });
  });

  it('needs a signed-in person', async () => {
    const env = await testEnv();
    expect((await call(env, 'POST', '/api/v1/enrollments/readiness', { body: { request: await ticket(env, PLAIN) } })).status).toBe(401);
    expect((await call(env, 'GET', '/api/v1/session/confirmation')).status).toBe(401);
  });
});

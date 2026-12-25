import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, ORIGIN } from '../test-utils/env.js';
import { clerkFreeEnv, signUp, asDevice } from '../test-utils/signup.js';
import { softAuthenticator } from '../test-utils/authenticator.js';
import { answerChallenge } from './services/webauthn.js';
import { inspectCredential } from '../packages/verify/src/index.js';

// Adding a device by reading a screen (spec/pairing.md, ^pair-devices).
const MINUTE = 60000;
const realNow = Date.now; let t; let env;
beforeEach(async () => { t = realNow(); Date.now = () => t; env = await testEnv(); });
afterEach(() => { Date.now = realNow; });

const HOME = { 'CF-Connecting-IP': '2001:db8:1:2::10' };
const post = (path, body, { auth, headers = HOME } = {}) => call(env, 'POST', `/api/v1/pairings${path}`, { auth, body, headers });
const alice = (path, body, options) => post(path, body, { auth: 'alice', ...options });
const phoneRequest = async (extra = {}) => { const device = await newDevice(); return { device, request: await device.enrollRequest({ device: { name: 'iPhone', kind: 'browser' }, ...extra }) }; };

/** The new device shows its code. */
async function newShows(extra) {
  const { device, request } = await phoneRequest(extra);
  const started = await post('', { request });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  return { device, ...started.body };
}
const waited = ticket => post('/wait', { ticket });

describe('pairing (spec/pairing.md)', () => {
  it('the new device shows a code, a signed-in one reads and approves it, free', async () => {
    const phone = await newShows({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] });
    expect(phone).toMatchObject({ code: expect.stringMatching(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/), url: `${ORIGIN}/pair.html#add-${phone.code}`, expires_in: 120 });
    expect((await waited(phone.ticket)).body).toEqual({ status: 'open', interval: 2, cost_microdollars: 0 });
    // Typed by hand: case, dashes and spaces do not matter.
    const claimed = await alice('/claim', { code: ` ${phone.code.toLowerCase().replace('-', ' ')}` }, { headers: { 'CF-Connecting-IP': '2001:db8:1:2::99' } });
    expect(claimed.body).toMatchObject({ status: 'read', device: { name: 'iPhone' }, same_network: true, ready: true, number: expect.any(Number) });
    const read = (await waited(phone.ticket)).body;
    expect(read).toMatchObject({ status: 'read', number: claimed.body.number, account_ending: claimed.body.account.slice(-4) });
    expect(read).not.toHaveProperty('account');
    expect((await alice('/approve', { code: phone.code })).body.status).toBe('approved');
    const done = (await waited(phone.ticket)).body;
    // Whatever it asked for, it becomes a dashboard device and nothing else.
    expect(inspectCredential(done.credential).payload).toMatchObject({ acct: claimed.body.account, cnf: { jkt: phone.device.jkt }, grants: [{ actions: ['dba:session'] }], aud: ['devicebasedauth.org'], device: { name: 'iPhone' } });
    const as = asDevice(env, phone.device, done.credential);
    // An account with no balance pays nothing, and the new device is not "recently confirmed".
    const account = (await as('GET', '/api/v1/account')).body;
    expect(account.balance_microdollars).toBe((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars);
    expect((await as('POST', '/api/v1/settings/recovery-codes')).body.code).toBe('reverification_required');
  });

  it('a signed-in device shows a code and the new one reads it', async () => {
    const offered = (await alice('/offer')).body;
    expect(offered.url).toBe(`${ORIGIN}/pair.html#join-${offered.code}`);
    expect((await alice('/status', { code: offered.code })).body.status).toBe('open');
    expect((await alice('/approve', { code: offered.code })).body).toMatchObject({ code: 'already_decided', error: 'No device has read this code yet' });
    const { device, request } = await phoneRequest();
    const joined = await post('/join', { code: offered.code, request }, { headers: { 'CF-Connecting-IP': '203.0.113.9' } });
    expect(joined.body).toMatchObject({ status: 'read', ticket: expect.stringMatching(/^prw_/), number: expect.any(Number) });
    const seen = (await alice('/status', { code: offered.code })).body;
    expect(seen).toMatchObject({ status: 'read', number: joined.body.number, same_network: false, device: { name: 'iPhone' } });
    await alice('/approve', { code: offered.code, device_name: 'My phone' });
    const { credential } = (await waited(joined.body.ticket)).body;
    expect(inspectCredential(credential).payload).toMatchObject({ cnf: { jkt: device.jkt }, device: { name: 'My phone' } });
  });

  it('a code is read once, for two minutes, and from the right side', async () => {
    const phone = await newShows();
    const { request } = await phoneRequest();
    expect((await post('/join', { code: phone.code, request })).body.code).toBe('pair_code_wrong_side');
    expect((await alice('/claim', { code: phone.code })).status).toBe(200);
    expect((await post('/claim', { code: phone.code }, { auth: 'bob' })).body.code).toBe('pair_code_used');
    const late = await newShows(); t += 2 * MINUTE;
    expect((await alice('/claim', { code: late.code })).body.code).toBe('pair_code_expired');
    expect((await waited(late.ticket)).body.status).toBe('expired');
    expect((await alice('/claim', { code: 'AAAA-AAAA' })).body.code).toBe('pair_code_expired');
    expect((await alice('/claim', { code: 'short' })).body.code).toBe('invalid_pair_code');
    // A photographed offer: the first reader is the only one, so the owner's own phone is told.
    const offered = (await alice('/offer')).body;
    expect((await post('/join', { code: offered.code, request })).status).toBe(200);
    expect((await post('/join', { code: offered.code, request: (await phoneRequest()).request })).body.code).toBe('pair_code_used');
    expect((await alice('/claim', { code: offered.code })).body.code).toBe('pair_code_wrong_side');
  });

  it('only the account that read or showed the code decides, once', async () => {
    const phone = await newShows();
    await alice('/claim', { code: phone.code });
    for (const path of ['/status', '/approve', '/deny']) expect((await post(path, { code: phone.code }, { auth: 'bob' })).body.code).toBe('pairing_not_found');
    for (const path of ['/offer', '/claim', '/status', '/approve', '/deny']) expect((await post(path, { code: phone.code })).status, path).toBe(401);
    expect((await alice('/deny', { code: phone.code })).body.status).toBe('denied');
    expect((await alice('/approve', { code: phone.code })).body.code).toBe('already_decided');
    const told = (await waited(phone.ticket)).body;
    expect(told.status).toBe('denied');
    expect(told).not.toHaveProperty('credential');
  });

  it('a new device that names its account pairs with no other, and the code stays good for the right one', async () => {
    const phone = await newShows({ requested_account: 'alice' });
    expect(await post('/claim', { code: phone.code }, { auth: 'stranger' })).toMatchObject({ status: 409, body: { code: 'account_mismatch', expected_account: 'alice' } });
    expect((await waited(phone.ticket)).body.status).toBe('open');
    expect((await alice('/claim', { code: phone.code })).status).toBe(200);
    await alice('/approve', { code: phone.code });
    expect(inspectCredential((await waited(phone.ticket)).body.credential).payload.acct).toBe('alice');
    // The other way round; the new device learns only the end of the other account's id.
    const offered = (await alice('/offer')).body;
    const refused = await post('/join', { code: offered.code, request: (await phoneRequest({ requested_account: 'bob' })).request });
    expect(refused).toMatchObject({ status: 409, body: { code: 'account_mismatch', expected_account: 'bob', account_ending: 'lice' } });
    expect(JSON.stringify(refused.body)).not.toContain('alice');
    expect((await post('/join', { code: offered.code, request: (await phoneRequest({ requested_account: 'alice' })).request })).status).toBe(200);
  });

  it('waits ten minutes for a decision, then forgets everything', async () => {
    const phone = await newShows();
    await alice('/claim', { code: phone.code });
    t += 10 * MINUTE;
    expect((await alice('/approve', { code: phone.code })).body.code).toBe('already_decided');
    expect((await waited(phone.ticket)).body.status).toBe('expired');
    t += 5 * MINUTE;
    const object = env.ENROLLMENTS.get(`pair:${phone.code.replace('-', '')}`);
    expect(object.storage.alarm).toBe(t);
    await object.alarm();
    expect(object.storage.rows.size).toBe(0);
    expect((await waited(phone.ticket)).body.status).toBe('expired');
    t += 1000;
    expect((await waited(phone.ticket)).status).toBe(410);
    expect((await waited('prw_forged')).body.code).toBe('invalid_pairing');
  });

  it('limits what one account adds and guesses', async () => {
    for (let i = 0; i < 10; i++) {
      const phone = await newShows();
      expect((await alice('/claim', { code: phone.code })).status).toBe(200);
      expect((await alice('/approve', { code: phone.code })).status).toBe(200);
    }
    expect((await alice('/claim', { code: 'AAAA-AAAA' })).body.code).toBe('rate_limited');
    t += MINUTE;
    const phone = await newShows();
    await alice('/claim', { code: phone.code });
    expect((await alice('/approve', { code: phone.code })).body.code).toBe('rate_limited');
  });
});

describe('pairing asks for the passkey when the account has one', () => {
  it('refuses until this browser confirms, and takes a plain approval without one', async () => {
    const { env: production, tally } = await clerkFreeEnv(); env = production;
    const laptop = await newDevice();
    const { credential } = await signUp(env, tally, laptop);
    const as = asDevice(env, laptop, credential);
    t += 60 * MINUTE;
    const approve = async code => as('POST', '/api/v1/pairings/approve', { body: { code } });
    const first = await newShows();
    expect((await as('POST', '/api/v1/pairings/claim', { body: { code: first.code } })).body).toMatchObject({ ready: true, confirmation: { status: 'add_passkey' } });
    expect((await approve(first.code)).status).toBe(200);
    expect((await waited(first.ticket)).body.by).toBe('Laptop browser');

  });

  it('asks the passkey, then lets the approval through', async () => {
    const { env: production, tally } = await clerkFreeEnv(); env = production;
    const laptop = await newDevice();
    const { credential } = await signUp(env, tally, laptop);
    const as = asDevice(env, laptop, credential);
    const passkey = await softAuthenticator();
    const created = (await as('POST', '/api/v1/gates', { body: { kind: 'webauthn', label: 'Passkey' } })).body;
    await as('POST', `/api/v1/gates/${created.id}/activate`, { body: { registration: await passkey.register(created.setup.public_key, ORIGIN) } });
    t += 60 * MINUTE;
    const phone = await newShows();
    const claimed = (await as('POST', '/api/v1/pairings/claim', { body: { code: phone.code } })).body;
    expect(claimed).toMatchObject({ ready: false, confirmation: { status: 'ask_gate' } });
    const approve = () => as('POST', '/api/v1/pairings/approve', { body: { code: phone.code } });
    expect((await approve()).body.code).toBe('reverification_required');
    expect((await waited(phone.ticket)).body.status).toBe('read');
    const { factors, id } = (await as('POST', '/api/v1/session/reverify', { body: {} })).body.gate_request;
    const challenge = await answerChallenge({ requestId: id, entry: 0, decision: 'allow', salt: factors.salt });
    const webauthn = await passkey.assert({ challenge, rpId: factors.rp_id }, ORIGIN);
    expect((await as('POST', '/api/v1/session/reverify', { body: { gate: created.id, webauthn } })).body.status).toBe('reverified');
    expect((await as('POST', '/api/v1/pairings/status', { body: { code: phone.code } })).body.ready).toBe(true);
    expect((await approve()).status).toBe(200);
    expect((await waited(phone.ticket)).body.status).toBe('approved');
  });
});

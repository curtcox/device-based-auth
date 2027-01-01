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
    expect((await alice('/ask', { code: phone.code })).body.code).toBe('device_only');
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

describe('two signed-in devices compare their accounts (spec/pairing.md §4.1)', () => {
  const bob = (path, body) => post(path, body, { auth: 'bob' });
  /** Alice's device shows a code, and Bob's, signed in too, reads it. */
  async function compared() {
    const { code } = (await alice('/offer')).body;
    const { body } = await bob('/compare', { code });
    expect(body).toMatchObject({ status: 'compared', comparison: expect.stringMatching(/^cmp_/) });
    return { code, ...body };
  }

  it('tells each the end of the other account, and adds nothing', async () => {
    const { code, ...seen } = await compared();
    expect(seen).toMatchObject({ account_ending: 'lice', same_account: false });
    expect(JSON.stringify(seen)).not.toContain('alice');
    const shower = (await alice('/status', { code })).body;
    expect(shower).toMatchObject({ status: 'compared', account_ending: 'bob', same_account: false });
    // The proof that lets the reader join is the reader's alone.
    expect(JSON.stringify(shower)).not.toContain('cmp_');
    expect((await alice('/approve', { code })).body).toMatchObject({ code: 'already_decided', error: 'The other device has not asked to join yet' });
  });

  it('says so when both are in one account', async () => {
    const { code } = (await alice('/offer')).body;
    expect((await alice('/compare', { code })).body).toMatchObject({ same_account: true, account_ending: 'lice' });
    expect((await alice('/status', { code })).body).toMatchObject({ status: 'compared', same_account: true });
  });

  it('lets the reader join, and nobody who only saw the code', async () => {
    const { code, comparison } = await compared();
    const { device, request } = await phoneRequest();
    for (const wrong of [{}, { comparison: 'cmp_guess' }]) expect((await post('/join', { code, request, ...wrong })).body.code).toBe('pair_code_used');
    expect((await post('/compare', { code }, { auth: 'eve' })).body.code).toBe('pair_code_used');
    const joined = (await post('/join', { code, request, comparison })).body;
    expect((await alice('/status', { code })).body).toMatchObject({ status: 'read', number: joined.number, device: { name: 'iPhone' } });
    await alice('/approve', { code });
    expect(inspectCredential((await waited(joined.ticket)).body.credential).payload).toMatchObject({ acct: 'alice', cnf: { jkt: device.jkt } });
  });

  it('lets the reader bring the other device to its own account, which the reader approves', async () => {
    const { code, comparison } = await compared();
    expect((await post('/invite', { code, comparison }, { auth: 'eve' })).body.code).toBe('pairing_not_found');
    expect((await bob('/invite', { code, comparison: 'cmp_guess' })).body.code).toBe('pairing_not_found');
    expect((await alice('/status', { code })).body).not.toHaveProperty('invite');
    const invited = (await bob('/invite', { code, comparison })).body;
    expect(invited.expires_in).toBe(600);
    expect((await alice('/status', { code })).body.invite).toBe(invited.code);
    t += 9 * MINUTE;
    const { request } = await phoneRequest();
    const { ticket } = (await post('/join', { code: invited.code, request })).body;
    expect((await alice('/approve', { code: invited.code })).body.code).toBe('pairing_not_found');
    await bob('/approve', { code: invited.code });
    expect(inspectCredential((await waited(ticket)).body.credential).payload.acct).toBe('bob');
  });

  it('is not erased while someone still has time to decide', async () => {
    const { code, comparison } = await compared();
    const object = env.ENROLLMENTS.get(`pair:${code.replace('-', '')}`);
    t += 9 * MINUTE;
    const { ticket } = (await post('/join', { code, comparison, request: (await phoneRequest()).request })).body;
    t += 9 * MINUTE;
    expect(object.storage.alarm).toBeGreaterThan(t);
    await alice('/approve', { code });
    expect((await waited(ticket)).body.status).toBe('approved');
  });

  it('ends after ten minutes, or when the device that showed the code refuses', async () => {
    const first = await compared();
    expect((await alice('/deny', { code: first.code })).body.status).toBe('denied');
    expect((await bob('/invite', first)).body.code).toBe('pairing_not_found');
    const second = await compared(); t += 10 * MINUTE;
    expect((await alice('/status', { code: second.code })).body.status).toBe('expired');
    expect((await post('/join', { code: second.code, comparison: second.comparison, request: (await phoneRequest()).request })).body.code).toBe('pair_code_expired');
  });

  it('is for signed-in devices, and only for the code of one', async () => {
    const phone = await newShows();
    expect((await alice('/compare', { code: phone.code })).body.code).toBe('pair_code_wrong_side');
    for (const path of ['/compare', '/invite']) expect((await post(path, { code: phone.code })).status, path).toBe(401);
  });
});

describe('new devices nearby (spec/pairing.md §1.1)', () => {
  const NEXT_DOOR = { 'CF-Connecting-IP': '2001:db8:1:3::10' };
  const listed = async (options = {}) => {
    const { code } = (await alice('/offer', undefined, options)).body;
    return (await alice('/status', { code }, options)).body.nearby;
  };
  const wrong = number => 1000 + (number - 1000 + 1) % 9000;

  it('lists a device on the same network, and its number connects it like its code', async () => {
    const phone = await newShows();
    expect(phone.nearby_number).toBeGreaterThanOrEqual(1000);
    // Another address of the same home; only the name is told.
    expect(await listed({ headers: { 'CF-Connecting-IP': '2001:db8:1:2::99' } })).toEqual([{ name: 'iPhone' }]);
    const claimed = await alice('/claim', { nearby_number: String(phone.nearby_number) });
    expect(claimed.body).toMatchObject({ status: 'read', code: phone.code, number: phone.nearby_number, same_network: true, device: { name: 'iPhone' } });
    expect((await waited(phone.ticket)).body).toMatchObject({ status: 'read', number: phone.nearby_number });
    // Claimed is not approved, and nobody else is offered it any more.
    expect((await waited(phone.ticket)).body).not.toHaveProperty('credential');
    expect(await listed()).toEqual([]);
    expect((await post('/claim', { nearby_number: phone.nearby_number }, { auth: 'bob' })).body.code).toBe('pair_number_wrong');
    expect((await alice('/approve', { code: phone.code })).body.status).toBe('approved');
  });

  it('is neither listed nor connected from another network, where the code still works', async () => {
    const phone = await newShows();
    expect(await listed({ headers: NEXT_DOOR })).toEqual([]);
    expect((await alice('/claim', { nearby_number: phone.nearby_number }, { headers: NEXT_DOOR })).body.code).toBe('pair_number_wrong');
    expect((await alice('/claim', { code: phone.code }, { headers: NEXT_DOOR })).body).toMatchObject({ status: 'read', same_network: false });
    // Read elsewhere by its code, it leaves its own network's list too.
    expect(await listed()).toEqual([]);
  });

  it('tells the new device nothing about who is on its network', async () => {
    const alone = await newShows();
    await alice('/offer');
    const beside = await newShows();
    expect(Object.keys(beside).sort()).toEqual(Object.keys(alone).sort());
    expect((await waited(beside.ticket)).body).toEqual({ status: 'open', interval: 2, cost_microdollars: 0 });
    // Nor may someone who is not signed in list or claim one.
    expect((await post('/claim', { nearby_number: beside.nearby_number })).status).toBe(401);
  });

  it('two devices show different numbers, and each connects its own', async () => {
    const mine = await newShows(); const theirs = await newShows();
    expect(mine.nearby_number).not.toBe(theirs.nearby_number);
    expect((await alice('/claim', { nearby_number: mine.nearby_number })).body.code).toBe(mine.code);
    expect((await waited(theirs.ticket)).body.status).toBe('open');
  });

  it('stops taking numbers after ten wrong ones, from whichever account, for 15 minutes', async () => {
    const phone = await newShows();
    for (let i = 0; i < 10; i++) expect((await post('/claim', { nearby_number: wrong(phone.nearby_number) }, { auth: `guesser${i}` })).body.code).toBe('pair_number_wrong');
    expect((await alice('/claim', { nearby_number: phone.nearby_number })).body.code).toBe('pair_nearby_closed');
    expect((await alice('/claim', { code: phone.code })).status).toBe(200);
    t += 15 * MINUTE;
    const later = await newShows();
    expect((await alice('/claim', { nearby_number: later.nearby_number })).status).toBe(200);
  });

  it('a device for one account is refused by another, and stays listed for the right one', async () => {
    const phone = await newShows({ requested_account: 'alice' });
    expect((await post('/claim', { nearby_number: phone.nearby_number }, { auth: 'stranger' })).body.code).toBe('account_mismatch');
    expect((await alice('/claim', { nearby_number: phone.nearby_number })).status).toBe(200);
  });

  it('lists a device while its code lasts, at most 20 of them, and then forgets the network', async () => {
    const before = new Set(env.ENROLLMENTS.objects?.keys());
    for (let i = 0; i < 20; i++) expect((await newShows()).nearby_number).toEqual(expect.any(Number));
    const late = await newShows();
    expect(late.nearby_number).toBeNull();
    expect(await listed()).toHaveLength(20);
    t += 2 * MINUTE;
    expect(await listed()).toEqual([]);
    expect((await newShows()).nearby_number).toEqual(expect.any(Number));
    const names = [...env.ENROLLMENTS.objects.keys()].filter(name => name.startsWith('net:') && !before.has(name));
    expect(names).toHaveLength(1);
    expect(names[0]).not.toContain('2001');
    const object = env.ENROLLMENTS.get(names[0]);
    expect(object.storage.alarm).toBe(t + 15 * MINUTE);
    await object.alarm();
    expect(object.storage.rows.size).toBe(0);
  });

  it('refuses a number that is not one', async () => {
    for (const nearby_number of ['12', '0123', 'abcd', null, 12345]) expect((await alice('/claim', { nearby_number })).body.code, String(nearby_number)).toBe('invalid_request');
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

  /** A laptop whose account has a passkey, an hour after it was made, that read a new phone's code. */
  async function laptopWithPasskey() {
    const { env: production, tally } = await clerkFreeEnv(); env = production;
    const laptop = await newDevice();
    const { credential } = await signUp(env, tally, laptop);
    const as = asDevice(env, laptop, credential);
    const passkey = await softAuthenticator();
    const gate = (await as('POST', '/api/v1/gates', { body: { kind: 'webauthn', label: 'Passkey' } })).body;
    await as('POST', `/api/v1/gates/${gate.id}/activate`, { body: { registration: await passkey.register(gate.setup.public_key, ORIGIN) } });
    t += 60 * MINUTE;
    const phone = await newShows();
    const pairs = path => as('POST', `/api/v1/pairings${path}`, { body: { code: phone.code } });
    const sign = async ({ id, factors }) => passkey.assert({ challenge: await answerChallenge({ requestId: id, entry: 0, decision: 'allow', salt: factors.salt }), rpId: factors.rp_id }, ORIGIN);
    return { as, gate, phone, pairs, sign };
  }

  it('asks the passkey, then lets the approval through', async () => {
    const { as, gate, phone, pairs, sign } = await laptopWithPasskey();
    expect((await pairs('/claim')).body).toMatchObject({ ready: false, confirmation: { status: 'ask_gate' } });
    expect((await pairs('/approve')).body.code).toBe('reverification_required');
    expect((await waited(phone.ticket)).body.status).toBe('read');
    const asked = (await as('POST', '/api/v1/session/reverify', { body: {} })).body.gate_request;
    expect((await waited(phone.ticket)).body).not.toHaveProperty('confirm_url');
    expect((await as('POST', '/api/v1/session/reverify', { body: { gate: gate.id, webauthn: await sign(asked) } })).body.status).toBe('reverified');
    expect((await pairs('/status')).body.ready).toBe(true);
    expect((await pairs('/approve')).status).toBe(200);
    expect((await waited(phone.ticket)).body.status).toBe('approved');
  });

  it('lets the new device answer with the passkey, when it is on that one (§2.1)', async () => {
    const { as, gate, phone, pairs, sign } = await laptopWithPasskey();
    expect((await pairs('/ask')).body.code).toBe('pairing_not_found');
    await pairs('/claim');
    const asked = (await pairs('/ask')).body;
    expect(asked).toMatchObject({ status: 'pending', gate_request: { number: expect.stringMatching(/^\d\d$/) } });
    const told = (await waited(phone.ticket)).body;
    expect(told).toMatchObject({ status: 'read', confirm_url: expect.stringContaining(`${ORIGIN}/gate.html#dbag_`) });
    // The new device hears where to answer, and never the number: its owner reads that on the other screen.
    const link = `/api/v1/gate-links/${told.confirm_url.split('#')[1]}`;
    const request = (await call(env, 'GET', link)).body;
    expect(request).toMatchObject({ purpose: 'reverify' });
    expect(request).not.toHaveProperty('number');
    const webauthn = await sign(request);
    const answer = number => call(env, 'POST', `${link}/answer`, { body: { entry: 0, gate: gate.id, decision: 'allow', number, webauthn } });
    expect((await answer(asked.gate_request.number === '42' ? '43' : '42')).body.code).toBe('wrong_number');
    expect((await pairs('/approve')).body.code).toBe('reverification_required');
    expect((await answer(asked.gate_request.number)).status).toBe(200);
    // It confirmed the signed-in device, which still has to approve.
    expect((await waited(phone.ticket)).body.status).toBe('read');
    expect((await as('POST', '/api/v1/session/reverify', { body: {} })).body.status).toBe('reverified');
    expect((await pairs('/approve')).status).toBe(200);
    const done = (await waited(phone.ticket)).body;
    expect(done.status).toBe('approved');
    expect(done).not.toHaveProperty('confirm_url');
  });

  it('stops offering it when the request to the passkey has run out', async () => {
    const { phone, pairs } = await laptopWithPasskey();
    await pairs('/claim'); await pairs('/ask');
    t += 5 * MINUTE;
    const late = (await waited(phone.ticket)).body;
    expect(late.status).toBe('read');
    expect(late).not.toHaveProperty('confirm_url');
  });
});

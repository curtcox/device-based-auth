// The owner as one of a circle's counted approvers, by passkey (^mp-owner-vote, spec/circles.md "The owner's vote").
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, newDevice, enroll, settle, testEnv } from '../test-utils/env.js';
import { softAuthenticator } from '../test-utils/authenticator.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { answerChallenge } from './services/webauthn.js';
import { DAY } from './utils/time.js';

let env, t;
const realNow = Date.now;
const ORIGIN = 'http://localhost:8787';
const { asker } = gateHelpers(() => env);
const { create, ready, join, activate, circle, propose, inbox, vote: theirs } = circleHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

/** A passkey of alice's. `uv` false: a key touched without PIN, fingerprint or face. */
async function passkey(uv = true) {
  const key = await softAuthenticator({ uv });
  const made = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webauthn', label: 'My key' } })).body;
  expect((await call(env, 'POST', `/api/v1/gates/${made.id}/activate`, { auth: 'alice', body: { registration: await key.register(made.setup.public_key, ORIGIN) } })).status).toBe(200);
  return { ...key, gate: made.id };
}

/** A circle that counts alice's vote, and a request that waits for it. */
async function asked({ members = ['bob', 'carol'], ...settings } = {}) {
  const gate = await ready(members, { n: 2, min_wait_s: 0, owner_votes: true, ...settings });
  const { ask, device, credential, deviceId } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
  expect((await ask()).code).toBe('gate_pending'); await settle(env);
  return { gate, ask, device, credential, deviceId };
}
const request = async () => (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0];

/** Alice's vote on the waiting request, signed by `key` for `signedFor`. */
async function vote(key, decision = 'allow', { auth = 'alice', headers, signedFor = decision } = {}) {
  const r = await request();
  const gate = r.entries[0].any[0];
  const webauthn = key && await key.assert({ challenge: await answerChallenge({ requestId: r.id, entry: 0, decision: signedFor, salt: r.factors?.salt ?? '' }), rpId: 'localhost' }, ORIGIN);
  const path = `/api/v1/gate-requests/${r.id}/answer`;
  return call(env, 'POST', path, { ...(headers ? { headers: await headers('POST', path) } : { auth }), body: { entry: 0, gate, decision, ...(webauthn ? { webauthn } : {}) } });
}

describe('the vote', () => {
  it('counts the owner as one of the n, and says so to everyone', async () => {
    const key = await passkey();
    const { ask } = await asked();
    expect((await inbox('bob'))[0]).toMatchObject({ n: 2, of: 3, owner_votes: true });
    expect((await request()).factors).toMatchObject({ rp_id: 'localhost', passkeys: [{ id: key.gate, label: 'My key', credential_id: key.id }] });
    expect((await vote(key)).body.status).toBe('pending');
    expect((await vote(key)).body.code).toBe('already_answered');
    expect((await request()).entries[0].gates[0]).toMatchObject({ owner_votes: true, approvals: [{ subject: 'alice', owner: true }] });
    expect(await theirs('bob')).toBe('allowed');
    expect(await ask()).toMatchObject({ allow: true, gates: [{ kind: 'circle', approvers: [{ subject: 'alice', owner: true }, { subject: 'bob' }] }] });
  });

  it('is not needed: the others can reach n alone', async () => {
    const { ask } = await asked();
    await theirs('bob');
    expect(await theirs('carol')).toBe('allowed');
    expect((await ask()).allow).toBe(true);
  });

  it('refuses the request like anyone\'s refusal', async () => {
    const key = await passkey();
    await asked();
    expect((await vote(key, 'deny')).body.status).toBe('denied');
  });

  it('is one vote against where votes are counted, and is waited for', async () => {
    const key = await passkey();
    await asked({ members: ['bob', 'carol', 'dave'], n: 3, on_deny: 'vote' });
    expect(await theirs('bob', 'deny')).toBe('pending');
    expect(await theirs('carol')).toBe('pending');
    expect((await vote(key, 'deny')).body.status).toBe('denied');
  });

  it('is kept when it comes before anyone was asked', async () => {
    const key = await passkey();
    const gate = await ready(['bob', 'carol'], { n: 2, min_wait_s: 0, owner_votes: true });
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
    await ask();
    expect((await vote(key)).body.status).toBe('pending');
    await settle(env);
    expect(await theirs('bob')).toBe('allowed');
  });
});

describe('what is not enough', () => {
  it('a signed-in browser without a passkey, a key without user verification, or one of someone else', async () => {
    const touched = await passkey(false);
    await asked();
    expect((await vote(null)).body.code).toBe('owner_vote_needs_passkey');
    expect((await vote(await softAuthenticator())).body.code).toBe('owner_vote_needs_passkey');
    expect((await vote(touched)).body.code).toBe('invalid_webauthn');
  });

  it('a signature for the other decision', async () => {
    const key = await passkey();
    await asked();
    expect((await vote(key, 'allow', { signedFor: 'deny' })).body.code).toBe('invalid_webauthn');
  });

  it('the approval of the device that asks, which may still refuse', async () => {
    const key = await passkey();
    const gate = await ready(['bob', 'carol'], { n: 2, min_wait_s: 0, owner_votes: true });
    // The owner's phone: a dashboard device that may also delete at hashbin.org.
    const phone = await newDevice();
    const session = (await enroll(env, 'alice', phone, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body.credential;
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }], 'alice', phone);
    await ask(); await settle(env);
    const headers = (method, path) => phone.headers(method, path, session);
    expect((await vote(key, 'allow', { headers })).body.code).toBe('self_approval');
    expect((await vote(key, 'deny', { headers })).body.status).toBe('denied');
  });

  it('a circle that does not count the owner', async () => {
    const key = await passkey();
    await asked({ owner_votes: false });
    expect((await request()).factors).toBeUndefined();
    expect((await vote(key)).body.code).toBe('not_the_gate');
  });
});

describe('the setting', () => {
  it('needs at least 2, one of them someone else', async () => {
    expect((await create({ n: 1, owner_votes: true })).body.code).toBe('invalid_gate');
    expect((await create({ owner_votes: 'yes' })).body.code).toBe('invalid_gate');
    const { id } = (await create({ n: 2, owner_votes: true })).body;
    expect((await call(env, 'POST', `/api/v1/gates/${id}/activate`, { auth: 'alice', body: {} })).body.code).toBe('circle_not_ready');
    await join(id, 'bob');
    await activate(id);
  });

  it('waits a day when turned on, and goes off at once', async () => {
    const id = await ready();
    expect((await propose(id, { owner_votes: true }, 'on')).body.status).toBe('announcing');
    await settle(env);
    expect((await circle(id)).owner_votes).toBe(false);
    t += DAY + 1;
    expect((await circle(id)).owner_votes).toBe(true);
    expect((await propose(id, { owner_votes: false }, 'off')).body.status).toBe('applied');
    expect((await circle(id)).owner_votes).toBe(false);
  });

  it('never counts for a sign-in, so a circle named there needs n others', async () => {
    const dashboard = id => call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { default: [{ any: [id], timeout_s: 300 }] } });
    const small = await ready(['bob'], { n: 2, owner_votes: true });
    expect((await dashboard(small)).body.code).toBe('circle_not_ready');
    const enough = await ready(['bob', 'carol'], { n: 2, owner_votes: true });
    expect((await dashboard(enough)).status).toBe(200);
    expect((await propose(enough, { remove_members: ['bob'] })).body).toMatchObject({ code: 'circle_not_ready', error: expect.stringContaining('sign-in gates name this circle') });
    expect((await propose(await ready(['bob', 'carol'], { n: 2, owner_votes: true }), { remove_members: ['bob'] })).status).toBe(200);
  });
});

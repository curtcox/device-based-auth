import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { newDevice, call, ORIGIN } from '../test-utils/env.js';
import { softAuthenticator } from '../test-utils/authenticator.js';
import { clerkFreeEnv, signUp, asDevice } from '../test-utils/signup.js';
import { inspectCredential } from '../packages/verify/src/index.js';
import { answerChallenge } from './services/webauthn.js';

// What a dashboard device may do without a recent sign-in (owner, 2026-12-18): add a first passkey
// that waits 72 hours, when nothing else can confirm the owner, and approve a device that only
// reads the account for a day.

const MINUTE = 60000; const HOUR = 60 * MINUTE;
const delayed = { kind: 'webauthn', label: 'Account passkey', delayed: true };
let env; let tally; let t; let laptop; let account; let credential; let as; const realNow = Date.now;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  ({ env, tally } = await clerkFreeEnv());
  laptop = await newDevice();
  ({ account, credential } = await signUp(env, tally, laptop));
  as = asDevice(env, laptop, credential);
});
afterEach(() => { Date.now = realNow; });

const alarm = () => env.ACCOUNTS.get(env.ACCOUNTS.idFromName(account)).alarm();
const gate = async id => (await as('GET', '/api/v1/gates')).body.items.find(g => g.id === id);

/** Register the delayed passkey from the stale laptop. */
async function addWaiting() {
  const created = await as('POST', '/api/v1/gates', { body: delayed });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  expect(created.body.setup.public_key.authenticatorSelection.userVerification).toBe('required');
  const key = await softAuthenticator();
  const done = await as('POST', `/api/v1/gates/${created.body.id}/activate`, { body: { registration: await key.register(created.body.setup.public_key, ORIGIN) } });
  return { id: created.body.id, key, done };
}

/** Enroll another device and approve it from the laptop. */
async function approve(grants, { lifetime, aud = ['devicebasedauth.org'] } = {}) {
  const device = await newDevice();
  const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud, grants, ...(lifetime ? { lifetime_seconds: lifetime } : {}), device: { name: 'Runner', kind: 'browser' } }) } });
  expect(start.status, JSON.stringify(start.body)).toBe(200);
  return { device, result: await as('POST', '/api/v1/enrollments/approve', { body: { request: start.body.request } }) };
}

describe('a first passkey that waits 72 hours', () => {
  it('counts only after the wait, and then confirms the browser', async () => {
    t += 11 * MINUTE;
    const { id, key, done } = await addWaiting();
    const activeAt = t + 72 * HOUR;
    expect(done.body).toMatchObject({ id, state: 'waiting', active_at: activeAt });
    expect((await as('GET', '/api/v1/account')).body.first_passkey).toMatchObject({ gate: id, label: 'Account passkey', active_at: activeAt, added_by: { cid: inspectCredential(credential).payload.cid, name: expect.any(String) } });

    t = activeAt - MINUTE; await alarm();
    expect((await gate(id)).state).toBe('waiting');
    expect((await as('POST', '/api/v1/session/reverify', { body: {} })).body.code).toBe('no_reverify_gate');
    // Nor can it let a new browser in yet.
    expect((await as('GET', '/api/v1/account/recovery')).body.recovery_gates).toEqual([]);

    t = activeAt; await alarm();
    expect((await gate(id)).state).toBe('active');
    expect((await as('GET', '/api/v1/account')).body.first_passkey).toBeUndefined();
    const asked = await as('POST', '/api/v1/session/reverify', { body: {} });
    const { id: request, factors } = asked.body.gate_request;
    expect(factors.entries[0].gates[0]).toMatchObject({ id, kind: 'webauthn' });
    const answer = await key.assert({ challenge: await answerChallenge({ requestId: request, entry: 0, decision: 'allow', salt: factors.salt }), rpId: factors.rp_id }, ORIGIN);
    const passed = await as('POST', '/api/v1/session/reverify', { body: { gate: id, webauthn: answer } });
    expect(passed.body.status, JSON.stringify(passed.body)).toBe('reverified');
    expect((await as('POST', '/api/v1/settings/recovery-codes')).status).toBe(200);
  });

  it('is cancelled by any dashboard sign-in without a confirmation, and can be asked for again', async () => {
    t += 11 * MINUTE;
    const { id } = await addWaiting();
    expect((await as('POST', '/api/v1/gates', { body: delayed })).body.code).toBe('first_passkey_waiting');
    expect((await as('DELETE', `/api/v1/gates/${id}`)).body).toMatchObject({ id, deleted: true });
    expect((await as('GET', '/api/v1/account')).body.first_passkey).toBeUndefined();
    t += 73 * HOUR; await alarm();
    expect(await gate(id)).toBeUndefined();
    expect((await addWaiting()).done.body.state).toBe('waiting');
  });

  it('never starts when the browser that asked was revoked', async () => {
    // A second dashboard browser, approved while the sign-up still counts, survives the first.
    const { device, result } = await approve([{ actions: ['dba:session'] }]);
    t += 11 * MINUTE;
    const { id } = await addWaiting();
    const other = asDevice(env, device, result.body.credential);
    const { cid } = inspectCredential(credential).payload;
    const revoked = await other('DELETE', `/api/v1/credentials/${cid}`);
    expect(revoked.status, JSON.stringify(revoked.body)).toBe(200);
    t += 72 * HOUR; await alarm();
    expect((await other('GET', '/api/v1/gates')).body.items.map(g => g.id)).not.toContain(id);
    expect((await other('GET', '/api/v1/account')).body.first_passkey).toBeUndefined();
  });

  it('is refused while the account has another way to prove its owner', async () => {
    expect((await as('POST', '/api/v1/settings/recovery-codes')).status).toBe(200);
    t += 11 * MINUTE;
    const refused = await as('POST', '/api/v1/gates', { body: delayed });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ code: 'other_way_in', error: expect.stringContaining('a recovery code') });
  });

  it('opens nothing else: other kinds, other gates and other devices still need a confirmation', async () => {
    const totp = (await as('POST', '/api/v1/gates', { body: { kind: 'totp', label: 'Phone' } })).body;
    const narrow = await approve([{ actions: ['dba:gates:write'] }]);
    const second = await approve([{ actions: ['dba:session'] }]);
    t += 11 * MINUTE;
    expect((await as('POST', '/api/v1/gates', { body: { ...delayed, kind: 'totp' } })).body.code).toBe('invalid_gate');
    expect((await as('POST', '/api/v1/gates', { body: { kind: 'webauthn', label: 'Now' } })).body.code).toBe('reverification_required');
    expect((await as('DELETE', `/api/v1/gates/${totp.id}`)).body.code).toBe('reverification_required');
    expect((await as('POST', `/api/v1/gates/${totp.id}/activate`, { body: { code: '000000' } })).body.code).toBe('reverification_required');
    // A device that may only change gates is not a person's dashboard.
    const tool = asDevice(env, narrow.device, narrow.result.body.credential);
    expect((await tool('POST', '/api/v1/gates', { body: delayed })).body.code).toBe('reverification_required');
    const { id } = await addWaiting();
    expect((await tool('DELETE', `/api/v1/gates/${id}`)).body.code).toBe('reverification_required');
    expect((await as('DELETE', `/api/v1/gates/${id}`)).status).toBe(200);
    // Another dashboard browser cannot finish this one's registration.
    const created = (await as('POST', '/api/v1/gates', { body: delayed })).body;
    const other = asDevice(env, second.device, second.result.body.credential);
    const registration = await (await softAuthenticator()).register(created.setup.public_key, ORIGIN);
    expect((await other('POST', `/api/v1/gates/${created.id}/activate`, { body: { registration } })).body.code).toBe('reverification_required');
  });
});

describe('approving a device that only reads the account for a day', () => {
  const DAY = 86400;
  beforeEach(() => { t += 11 * MINUTE; });

  it('needs no confirmation, and the day is final even when it renews', async () => {
    const { device, result } = await approve([{ actions: ['dba:credentials:read'] }], { lifetime: DAY });
    expect(result.status, JSON.stringify(result.body)).toBe(200);
    const first = inspectCredential(result.body.credential).payload;
    const end = Math.floor(t / 1000) + DAY;
    expect(first.exp).toBe(end);
    t += 20 * HOUR;
    const renewed = await asDevice(env, device, result.body.credential)('POST', `/api/v1/credentials/${first.cid}/renew`, { body: {} });
    expect(renewed.status, JSON.stringify(renewed.body)).toBe(200);
    expect(inspectCredential(renewed.body.credential).payload.exp).toBe(end);
  });

  it('still needs one for longer, for anything that writes, and for wildcards', async () => {
    const code = async (actions, lifetime) => (await approve([{ actions }], { lifetime })).result.body.code;
    expect(await code(['dba:credentials:read'], DAY + 1)).toBe('reverification_required');
    expect(await code(['dba:credentials:read'])).toBe('reverification_required');
    expect(await code(['dba:credentials:read', 'dba:credentials:revoke'], DAY)).toBe('reverification_required');
    expect(await code(['dba:session'], DAY)).toBe('reverification_required');
    expect(await code(['dba:*'], DAY)).toBe('reverification_required');
    expect(await code(['dba:credentials:*'], DAY)).toBe('reverification_required');
  });
});

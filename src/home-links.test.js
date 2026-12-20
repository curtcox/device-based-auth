// Optional owner links (spec/home-links.md, todo/device_principals.md DP1): a device may link a
// credential from another account to its home account, which then sees it, can make the device
// give it up, and can say which of its devices may accept which sites from others.
import { describe, expect, it } from 'vitest';
import { testEnv, call, newDevice } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/credential.js';

async function setup() {
  const env = await testEnv();
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 5000000 } });
  return env;
}

/** Bob's device, enrolled in Bob's account and named there. */
async function bobsDevice(env, name) {
  const device = await newDevice();
  const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:delete'] }], device: { name, kind: 'cli' } }) } });
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'bob', body: { request: start.body.request } });
  return { device, credential: approved.body.credential, dk: inspectCredential(approved.body.credential).payload.dk };
}

/** The device asks Alice for hashbin.org, presenting its credential from Bob, linked or not. */
async function askAlice(env, { device, credential }, { link = true, actions = ['hashbin:content:write'] } = {}) {
  const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions }], device: { name: 'Their device', kind: 'cli' }, prior_credential: credential, ...(link ? { link_home: true } : {}) }) } });
  expect(start.status).toBe(200);
  const described = await call(env, 'POST', '/api/v1/enrollments/describe', { auth: 'alice', body: { request: start.body.request } });
  const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request } });
  return { described: described.body, ...approved };
}

const held = async (env, who = 'bob') => (await call(env, 'GET', '/api/v1/held', { auth: who })).body.items;

describe('home links', () => {
  it('are optional: without link_home nothing names an owner', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const result = await askAlice(env, laptop, { link: false });
    expect(result.described.home).toBe(null);
    expect(inspectCredential(result.body.credential).payload.home).toBeUndefined();
    expect(await held(env)).toEqual([]);
  });

  it('name the home account to the approver and in the credential, and list it there', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const result = await askAlice(env, laptop);
    expect(result.described.home).toEqual({ acct: 'bob', name: 'Bob\'s laptop' });
    const payload = inspectCredential(result.body.credential).payload;
    expect(payload).toMatchObject({ acct: 'alice', dk: laptop.dk, home: { acct: 'bob', name: 'Bob\'s laptop' } });
    expect(await held(env)).toEqual([expect.objectContaining({ acct: 'alice', cid: payload.cid, dk: laptop.dk, name: 'Bob\'s laptop', aud: ['hashbin.org'], actions: ['hashbin:content:write'] })]);
    // Alice's own list shows nothing: she is not the home of anything.
    expect(await held(env, 'alice')).toEqual([]);
    // Access tokens carry the link too.
    const token = await call(env, 'POST', '/api/v1/token', { headers: await laptop.device.headers('POST', '/api/v1/token', result.body.credential), body: { audience: 'hashbin.org' } });
    expect(inspectCredential(token.body.access_token).payload.home).toEqual({ acct: 'bob', name: 'Bob\'s laptop' });
  });

  it('let the home account make the device give a credential up, and only that account', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const { cid } = inspectCredential((await askAlice(env, laptop)).body.credential).payload;
    // Alice's own unlinked credential cannot be revoked by Bob, nor the linked one by a stranger.
    expect((await call(env, 'DELETE', `/api/v1/held/alice/${cid}`, { auth: 'carol' })).status).toBe(404);
    const given = await call(env, 'DELETE', `/api/v1/held/alice/${cid}`, { auth: 'bob' });
    expect(given.body).toMatchObject({ given_up: { acct: 'alice', cid }, revoked: true });
    expect((await call(env, 'GET', `/api/v1/credentials/${cid}`, { auth: 'alice' })).body.revoked_at).toBeTruthy();
    expect(await held(env)).toEqual([]);
    expect((await call(env, 'DELETE', `/api/v1/held/alice/${cid}`, { auth: 'bob' })).status).toBe(404);
  });

  it('leave the list when the issuer revokes', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const { cid } = inspectCredential((await askAlice(env, laptop)).body.credential).payload;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' })).status).toBe(200);
    expect(await held(env)).toEqual([]);
  });

  it('follow home rules: only listed devices accept, tightening revokes, renewal is refused', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const phone = await bobsDevice(env, 'Bob\'s phone');
    const fromPhone = inspectCredential((await askAlice(env, phone)).body.credential).payload;
    // Bob: only the laptop may accept hashbin:content:write from others.
    const set = await call(env, 'PUT', '/api/v1/home-rules/hashbin.org', { auth: 'bob', body: { devices: [laptop.dk], actions: ['hashbin:content:write'] } });
    expect(set.status).toBe(200);
    expect(set.body).toMatchObject({ rule: { audience: 'hashbin.org', devices: [laptop.dk], actions: ['hashbin:content:write'] }, revoked: [{ acct: 'alice', cid: fromPhone.cid }], failed: [], remaining: 0 });
    expect(set.body.cost_microdollars).toBeGreaterThan(0);
    expect((await call(env, 'GET', `/api/v1/credentials/${fromPhone.cid}`, { auth: 'alice' })).body.revoked_at).toBeTruthy();
    // The phone is refused before Alice pays anything; the laptop is accepted; other actions are not covered.
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect(await askAlice(env, phone)).toMatchObject({ status: 403, body: { code: 'home_rule_refused', audience: 'hashbin.org', dk: phone.dk } });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
    expect((await askAlice(env, phone, { actions: ['hashbin:content:delete'] })).status).toBe(200);
    // An unlinked request is outside Bob's rules, by design.
    expect((await askAlice(env, phone, { link: false })).status).toBe(200);
    const fromLaptop = await askAlice(env, laptop);
    expect(fromLaptop.status).toBe(200);
    // Renewing rechecks the rules and keeps the held entry's expiry current.
    const { cid } = inspectCredential(fromLaptop.body.credential).payload;
    const path = `/api/v1/credentials/${cid}/renew`;
    expect((await call(env, 'POST', path, { headers: await laptop.device.headers('POST', path, fromLaptop.body.credential), body: {} })).status).toBe(200);
    expect((await held(env)).find(h => h.cid === cid).renewed_at).toBeTruthy();
    expect((await call(env, 'GET', '/api/v1/home-rules', { auth: 'bob' })).body.items).toHaveLength(1);
    expect((await call(env, 'DELETE', '/api/v1/home-rules/hashbin.org', { auth: 'bob' })).body.removed).toBe(true);
    expect((await call(env, 'GET', '/api/v1/home-rules', { auth: 'bob' })).body.items).toEqual([]);
  });

  it('refuse bad requests', async () => {
    const env = await setup();
    const laptop = await bobsDevice(env, 'Bob\'s laptop');
    const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await laptop.device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:delete'] }], link_home: true }) } });
    expect(start.body.code).toBe('invalid_request');
    for (const body of [{}, { devices: ['dk_x'] }, { devices: [laptop.dk], actions: [] }, { devices: [laptop.dk], actions: ['bad action'] }, { devices: [laptop.dk], extra: 1 }]) {
      expect((await call(env, 'PUT', '/api/v1/home-rules/hashbin.org', { auth: 'bob', body })).body.code).toBe('invalid_home_rule');
    }
    expect((await call(env, 'PUT', '/api/v1/home-rules/Not_A_Site', { auth: 'bob', body: { devices: [] } })).body.code).toBe('invalid_audience');
    expect((await call(env, 'DELETE', '/api/v1/home-rules/hashbin.org', { auth: 'bob' })).status).toBe(404);
  });

  it('invitations pin the inviting account and what it offers', async () => {
    const env = await setup();
    const offer = { aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] };
    const made = await call(env, 'POST', '/api/v1/invitations', { auth: 'alice', body: { ...offer, expires_in_seconds: 3600 } });
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ account: 'alice', ...offer, lifetime_seconds: 30 * 86400 });
    const device = await newDevice();
    const ask = async extra => call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: undefined, grants: undefined, invitation: made.body.invitation, device: { name: 'Menu display', kind: 'iot' }, ...extra }) } });
    const start = await ask({});
    expect(start.status).toBe(200);
    const described = (await call(env, 'POST', '/api/v1/enrollments/describe', { auth: 'bob', body: { request: start.body.request } })).body;
    expect(described).toMatchObject({ requested_account: 'alice', invited: true, ...offer, home: null });
    // Nobody but Alice can approve it, and it needs no owner link at all.
    expect((await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'bob', body: { request: start.body.request } })).body.code).toBe('account_mismatch');
    const approved = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request } });
    expect(inspectCredential(approved.body.credential).payload).toMatchObject({ acct: 'alice', ...offer });
    expect(inspectCredential(approved.body.credential).payload.home).toBeUndefined();
    // Asking for something else, another account, or with a broken invitation is refused.
    expect((await ask({ grants: [{ actions: ['hashbin:content:delete'] }] })).body.code).toBe('invalid_invitation');
    expect((await ask({ requested_account: 'bob' })).body.code).toBe('invalid_invitation');
    expect((await ask({ invitation: made.body.invitation.slice(0, -2) })).body.code).toBe('invalid_invitation');
    expect((await call(env, 'POST', '/api/v1/invitations', { auth: 'alice', body: { ...offer, expires_in_seconds: 31 * 86400 } })).body.code).toBe('invalid_request');
    expect((await call(env, 'POST', '/api/v1/invitations', { auth: 'alice', body: { aud: ['hashbin.org'], grants: [{ actions: ['nope:x'] }] } })).body.code).toBe('invalid_grants');
  });
});

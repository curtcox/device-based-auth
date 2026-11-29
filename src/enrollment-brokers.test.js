import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, newDevice, ORIGIN } from '../test-utils/env.js';
import { inspectCredential, verifyCredential, verifyEvent } from '../packages/verify/src/index.js';

let env, sent;
const grant = { actions: ['hashbin:content:write'] };
const requestFor = async extra => (await newDevice()).enrollRequest({ aud: ['hashbin.org'], grants: [grant], requested_by: 'https://cronly.org', requested_account: 'alice', revocation_observers: ['cronly.org'], device: { name: 'cronly.org job backup', kind: 'server' }, ...extra });
const start = async extra => call(env, 'POST', '/api/v1/enrollments', { body: { request: await requestFor(extra) } });
beforeEach(async () => {
  sent = [];
  env = await testEnv({ WEBHOOK_FETCH: async (url, init) => { sent.push({ url, body: init.body }); return new Response('ok'); } });
  for (const account of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: account, body: { amount_microdollars: 1000000 } });
});

describe('first-party server enrollment (B11 J6)', () => {
  it('pins approval to the already-linked account, before charging or issuing', async () => {
    const began = await start(); expect(began.status).toBe(200);
    const described = await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request: began.body.request } });
    expect(described.body).toMatchObject({ requested_account: 'alice', revocation_observers: ['cronly.org'] });
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars;
    const denied = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'bob', body: { request: began.body.request } });
    expect(denied.body.code).toBe('account_mismatch');
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'bob' })).body.balance_microdollars).toBe(before);
    expect((await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: began.body.request } })).status).toBe(200);
  });

  it('notifies a broker of revocation without adding that broker to the credential audiences', async () => {
    await call(env, 'PATCH', '/api/v1/audiences/cronly.org', { auth: 'operator', body: { revocation_webhook: 'https://cronly.org/api/dba/events' } });
    const began = await start();
    const issued = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: began.body.request } });
    expect(issued.status).toBe(200);
    const payload = inspectCredential(issued.body.credential).payload;
    expect(payload.aud).toEqual(['hashbin.org']); expect(payload.revocation_observers).toEqual(['cronly.org']);
    const keys = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    await expect(verifyCredential(issued.body.credential, { issuer: ORIGIN, audience: 'cronly.org', jwks: keys })).rejects.toBeTruthy();
    await call(env, 'DELETE', `/api/v1/credentials/${issued.body.cid}`, { auth: 'alice' });
    await env.ACCOUNTS.get('alice').deliverOutbox(Date.now());
    expect(sent).toHaveLength(1); expect(sent[0].url).toBe('https://cronly.org/api/dba/events');
    expect((await verifyEvent(sent[0].body, { issuer: ORIGIN, audience: 'cronly.org', jwks: keys })).payload).toMatchObject({ type: 'credentials.revoked', credentials: [{ cid: issued.body.cid }] });
  });

  it('refuses arbitrary observers, mismatched origins and invalid account identifiers', async () => {
    for (const extra of [{ revocation_observers: ['evil.example'] }, { revocation_observers: ['hashbin.org'] }, { requested_by: 'https://evil.example' }, { revocation_observers: ['cronly.org', 'subetha.us'] }, { requested_account: 'alice\n' }]) expect((await start(extra)).status).toBe(400);
    expect((await env.ACCOUNTS.get('alice').storage.list({ prefix: 'cred:' })).size).toBe(0);
  });

  it('does not let observers exceed the existing eight-site revocation bound', async () => {
    const result = await start({ aud: Array.from({ length: 8 }, (_, i) => `site${i}.example`) });
    expect(result.body.code).toBe('invalid_observer');
  });

  it('refuses broker options when redeeming a preapproved fleet template', async () => {
    const created = await call(env, 'POST', '/api/v1/enrollment-tokens', { auth: 'alice', body: { aud: ['hashbin.org'], grants: [grant] } });
    const response = await call(env, 'POST', '/api/v1/enrollments/redeem', { body: { enrollment_token: created.body.token, request: await requestFor({}) } });
    expect(response.body.code).toBe('invalid_request');
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, worker, ORIGIN } from '../test-utils/env.js';
import { inspectCredential, decodeJws } from '../packages/verify/src/index.js';
import { gateHelpers } from '../test-utils/gates.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';

// STATUS B17 VX7: the shared SSF receiver (POST /api/v1/ssf/<provider>, RFC 8417/8935), with
// Google's RISC stream as its first transmitter (todo/google_integration.md §13.3).

const RISC = 'https://schemas.openid.net/secevent/risc/event-type/';
const AUDIENCE = '123456789-abc.apps.googleusercontent.com';
const GOOGLE = { provider: 'google', subject: '110169484474386276334', display: { email: 'alice@example.com' } };
const CUSTOMER = 'C01abcdef';
const ORG_GRANT = { actions: ['hashbin:content:write'], require: { google: { customer_id: CUSTOMER } } };

let env; let google; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  clearIssuerKeys();
  env = await testEnv();
  google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com/' });
  const risc = async url => String(url) === 'https://accounts.google.com/.well-known/risc-configuration' ? Response.json({ issuer: google.issuer, jwks_uri: google.jwksUri }) : null;
  env.PROVIDER_FETCH = combineFetchers(risc, google.fetcher);
  env.GOOGLE_RISC_AUDIENCES = `other.apps.googleusercontent.com, ${AUDIENCE}`;
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { phoneGate } = gateHelpers(() => env);

/** A SET as Google sends it: no exp, the subject inside the event. */
const set = (type, { sub = GOOGLE.subject, extra = {}, claims = {}, ...options } = {}) =>
  google.token({ aud: AUDIENCE, exp: undefined, nbf: undefined, events: { [`${RISC}${type}`]: { subject: { subject_type: 'iss-sub', iss: 'https://accounts.google.com/', sub }, ...extra } }, ...claims }, { typ: 'secevent+jwt', ...options });
const push = (token, providerId = 'google') => worker.fetch(new Request(`${ORIGIN}/api/v1/ssf/${providerId}`, { method: 'POST', headers: { 'Content-Type': 'application/secevent+jwt', Accept: 'application/json' }, body: token }), env);
const memberships = async () => (await call(env, 'GET', '/api/v1/memberships', { auth: 'alice' })).body.items;
const link = () => call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GOOGLE });
const member = () => call(env, 'POST', '/api/v1/dev/roster', { auth: 'alice', body: { identity: GOOGLE, provider: 'google', org: CUSTOMER, member: true } });

describe('SSF receiver (VX7)', () => {
  it('answers only for configured providers and verified tokens', async () => {
    expect((await push(await set('verification'), 'github')).status).toBe(404);
    delete env.GOOGLE_RISC_AUDIENCES;
    expect((await (await push(await set('verification'))).json()).code).toBe('ssf_not_configured');
    env.GOOGLE_RISC_AUDIENCES = AUDIENCE;
    expect((await push(await set('verification', { extra: { state: 'abc' } }))).status).toBe(202);
    const wrongAud = await push(await google.token({ aud: 'someone-else', exp: undefined, events: { [`${RISC}verification`]: {} } }));
    expect(wrongAud.status).toBe(400);
    expect(await wrongAud.json()).toMatchObject({ err: 'invalid_audience' });
    const otherIssuer = await fakeOidcIssuer({ issuer: 'https://evil.example' });
    expect(await (await push(await otherIssuer.token({ aud: AUDIENCE, events: {} }))).json()).toMatchObject({ err: 'invalid_issuer' });
    // Google's issuer name, but a key Google never published.
    const forger = await fakeOidcIssuer({ issuer: 'https://accounts.google.com/' });
    expect(await (await push(await forger.token({ aud: AUDIENCE, exp: undefined, events: {} }))).json()).toMatchObject({ err: 'authentication_failed' });
    expect(await (await push('not a jwt')).json()).toMatchObject({ err: 'invalid_request' });
    expect(await (await push(await set('verification', { now: Math.floor(t / 1000) - 2 * 86400 }))).json()).toMatchObject({ err: 'invalid_request' });
  });

  it('discards events about identities nobody linked', async () => {
    expect((await push(await set('account-disabled', { sub: '999' }))).status).toBe(202);
    expect((await push(await set('sessions-revoked', { claims: { events: { 'https://example.com/unknown': {} } } }))).status).toBe(202);
  });

  it('sessions revoked: memberships stop counting and confirmations must be renewed, nothing is revoked', async () => {
    await link(); await member();
    expect((await memberships())[0].live).toBe(true);
    const { gate, as } = await phoneGate();
    const device = await newDevice();
    const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [ORG_GRANT], device: { name: 'Kiosk', kind: 'cli' } }) } });
    const credential = (await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request, confirm: { gates: [{ any: [gate], timeout_s: 120 }], every_s: 600 } } })).body.credential;
    const { cid } = inspectCredential(credential).payload;
    const confirm = async () => (await call(env, 'POST', `/api/v1/credentials/${cid}/confirm`, { headers: await device.headers('POST', `/api/v1/credentials/${cid}/confirm`, credential), body: {} })).body;
    const confirmOnce = async () => { const pending = await confirm(); await as('POST', `/api/v1/gate-requests/${pending.gate_request.id}/answer`, { gate, decision: 'allow' }); return confirm(); };
    expect(decodeJws((await confirmOnce()).confirmation).payload.orgs).toBe(true);
    const token = await set('sessions-revoked');
    expect((await push(token)).status).toBe(202);
    expect((await memberships())[0].live).toBe(false);
    const record = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.find(c => c.cid === cid);
    expect(record.revoked_at).toBeFalsy();
    // The device must confirm again, and that confirmation no longer says orgs.
    t += 1000;
    expect(decodeJws((await confirmOnce()).confirmation).payload.orgs).toBeUndefined();
    // A redelivered SET is applied once.
    expect((await push(token)).status).toBe(202);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.filter(e => e.type === 'identity.signal.refresh');
    expect(audit).toHaveLength(1);
  });

  it('account disabled: credentials relying on the identity are revoked', async () => {
    await link(); await member();
    const d = await newDevice();
    const shown = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: d.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], require: { subject: ['google'] } }] } });
    expect(shown.status, JSON.stringify(shown.body)).toBe(200);
    const plain = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: (await newDevice()).publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] } });
    expect((await push(await set('account-disabled', { extra: { reason: 'hijacking' } }))).status).toBe(202);
    const items = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items;
    expect(items.find(c => c.cid === shown.body.cid).revoked_at).toBeTruthy();
    expect(items.find(c => c.cid === plain.body.cid).revoked_at).toBeFalsy();
    expect(await memberships()).toEqual([]);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items;
    expect(audit.find(e => e.type === 'identity.signal.disabled')).toMatchObject({ reason: 'hijacking' });
  });
});

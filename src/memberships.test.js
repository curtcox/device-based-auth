import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, worker, ORIGIN, runAlarms } from '../test-utils/env.js';
import { inspectCredential, createProof, decodeJws, createVerifier } from '../packages/verify/src/index.js';
import { gateHelpers } from '../test-utils/gates.js';

// STATUS B17 VX7: the membership cache behind organisation requirements: /authorize reads it,
// confirmations say `orgs: true` only when it holds, and losing a membership (or unlinking the
// identity) revokes credentials whose devices may hold such a confirmation (offboarding).

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { phoneGate, asker } = gateHelpers(() => env);

const GH = { provider: 'github', subject: '583231', display: { login: 'octocat' } };
const ORG_GRANT = { actions: ['hashbin:content:write'], require: { github: { org_id: '9919' } } };
const member = (member, extra = {}) => call(env, 'POST', '/api/v1/dev/roster', { auth: 'alice', body: { identity: GH, provider: 'github', org: '9919', member, ...extra } });

describe('membership cache (VX7)', () => {
  it('needs a linked identity of the right vendor', async () => {
    expect((await member(true)).body).toMatchObject({ linked: false });
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH });
    expect((await call(env, 'POST', '/api/v1/dev/roster', { auth: 'alice', body: { identity: GH, provider: 'entra', org: '11111111-2222-3333-4444-555555555555', member: true } })).body.code).toBe('invalid_membership');
    expect((await member(true, { org: 'acme' })).body.code).toBe('invalid_membership');
    expect((await member(true, { ttl_s: 10 })).body.code).toBe('invalid_membership');
    expect((await member(true)).body).toMatchObject({ linked: true, roster: { was: true, is: true }, revoked: [] });
    expect((await call(env, 'GET', '/api/v1/memberships', { auth: 'alice' })).body.items).toMatchObject([{ provider: 'github', org: '9919', member: true, source: 'dev', live: true }]);
  });

  it('online authorization follows the cache, including expiry', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH });
    const { ask } = await asker([ORG_GRANT]);
    expect(await ask('hashbin:content:write')).toMatchObject({ allow: false, per_grant_reasons: [['org_membership_required']] });
    await member(true, { ttl_s: 3600 });
    expect(await ask('hashbin:content:write')).toMatchObject({ allow: true });
    t += 3601000;
    expect((await ask('hashbin:content:write')).allow).toBe(false);
    await member(true);
    expect((await ask('hashbin:content:write')).allow).toBe(true);
    await member(false);
    expect((await ask('hashbin:content:write')).allow).toBe(false);
  });

  it('confirmations carry orgs only while memberships hold; losing one revokes the credential', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH });
    const { gate, as } = await phoneGate();
    const device = await newDevice();
    const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [ORG_GRANT], device: { name: 'Kiosk', kind: 'cli' } }) } });
    const approve = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.body.request, confirm: { gates: [{ any: [gate], timeout_s: 120 }], every_s: 600 } } });
    const credential = approve.body.credential;
    const { cid } = inspectCredential(credential).payload;
    const confirm = async () => (await call(env, 'POST', `/api/v1/credentials/${cid}/confirm`, { headers: await device.headers('POST', `/api/v1/credentials/${cid}/confirm`, credential), body: {} })).body;
    const confirmOnce = async () => {
      const pending = await confirm();
      await as('POST', `/api/v1/gate-requests/${pending.gate_request.id}/answer`, { gate, decision: 'allow' });
      return confirm();
    };
    let verifier = createVerifier({ audience: 'hashbin.org', issuer: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env), now: () => Math.floor(t / 1000) });
    const url = 'https://hashbin.org/api/content';
    const offline = async confirmation => verifier.verifyRequest(new Request(url, { method: 'POST', headers: { Authorization: `DBA ${credential}`, DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential, now: Math.floor(t / 1000) }), 'DBA-Confirmation': confirmation } }), { action: 'hashbin:content:write' });

    // No membership yet: confirmed, but without orgs, so offline it stays online-only.
    const plain = await confirmOnce();
    expect(decodeJws(plain.confirmation).payload.orgs).toBeUndefined();
    expect(await offline(plain.confirmation)).toMatchObject({ allow: false, reasons: [['online_required']] });
    // A member: the next confirmation says orgs, and offline verifiers accept it.
    await member(true);
    t += 1000;
    const withOrgs = await confirmOnce();
    expect(decodeJws(withOrgs.confirmation).payload.orgs).toBe(true);
    expect(await offline(withOrgs.confirmation)).toMatchObject({ allow: true });
    // Offboarding: the membership ends, the credential is revoked (status list), so offline fails too.
    const lost = await member(false);
    expect(lost.body.revoked).toEqual([cid]);
    await runAlarms(env);
    verifier = createVerifier({ audience: 'hashbin.org', issuer: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env), now: () => Math.floor(t / 1000) });
    const after = await offline(withOrgs.confirmation).catch(e => ({ allow: false, code: e.code }));
    expect(after).toMatchObject({ allow: false, code: 'revoked' });
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.map(e => e.type);
    expect(audit).toEqual(expect.arrayContaining(['membership.gained', 'membership.lost', 'credential.revoked']));
  });

  it('unlinking the identity forgets its memberships and offboards', async () => {
    const { id } = (await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH })).body;
    await member(true);
    const { ask } = await asker([ORG_GRANT]);
    expect((await ask('hashbin:content:write')).allow).toBe(true);
    const gone = await call(env, 'DELETE', `/api/v1/identities/${id}`, { auth: 'alice' });
    expect(gone.body.revoked).toEqual([]);
    expect((await call(env, 'GET', '/api/v1/memberships', { auth: 'alice' })).body.items).toEqual([]);
    expect((await ask('hashbin:content:write')).allow).toBe(false);
  });
});

// Sign-in session identifiers (`sid`) and `sessions.revoked` webhooks (^session-events, spec/events.md §5b).
import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, runAlarms, worker, ORIGIN, requestToken } from '../test-utils/env.js';
import { asDevice } from '../test-utils/signup.js';
import { createVerifier, createOidcClient, decodeJws, signJws, sha256b64u, inspectCredential } from '../packages/verify/src/index.js';
import { SIGN_IN_SESSIONS_MAX } from './utils/limits.js';

const verifier = 'v'.repeat(50);

let env; let sent; let answer;
beforeEach(async () => {
  sent = []; answer = () => new Response('ok');
  env = await testEnv({
    DOMAIN_FETCH: async () => Response.json({ account: 'operator' }),
    WEBHOOK_FETCH: async (url, init) => {
      const payload = decodeJws(init.body).payload;
      sent.push({ url, body: init.body, type: payload.type, payload });
      return answer(url, payload);
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 2_000_000 } });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 5_000_000 } });
});

const setHook = (aud, url) => call(env, 'PATCH', `/api/v1/audiences/${aud}`, { auth: 'operator', body: { revocation_webhook: url } });
const verifierFor = audience => createVerifier({ issuer: ORIGIN, audience, fetch: (url, init) => worker.fetch(new Request(url, init), env) });

async function browserDevice(name) {
  const device = await newDevice();
  const request = await device.enrollRequest({ aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], device: { name, kind: 'browser' } });
  const started = await call(env, 'POST', '/api/v1/enrollments', { body: { request } });
  const issued = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: started.body.request } });
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  return { device, cid: issued.body.cid, id: issued.body.device_id, credential: issued.body.credential, as: asDevice(env, device, issued.body.credential) };
}

async function signInAs(as, client_id, redirect_uri = `https://${client_id}/auth/dba/callback`) {
  const approved = await as('POST', '/oauth/authorize', {
    body: { client_id, redirect_uri, response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true }
  });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const tokens = await requestToken(env, { grant_type: 'authorization_code', code, redirect_uri, client_id, code_verifier: verifier });
  expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
  const id = decodeJws(tokens.body.id_token).payload;
  const access = decodeJws(tokens.body.access_token).payload;
  const info = (await call(env, 'GET', '/oauth/userinfo', { auth: `Bearer ${tokens.body.access_token}` })).body;
  return { id, access, info, tokens: tokens.body };
}

async function registerSite(name, extra = {}) {
  const created = await call(env, 'POST', '/api/v1/audiences', {
    auth: 'operator',
    body: { name, namespace: name.replace(/[^a-z0-9]/g, ''), redirect_uris: [`https://${name}/callback`], catalog: [{ action: `${name.replace(/[^a-z0-9]/g, '')}:read`, description: 'Read' }], ...extra }
  });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  return created.body;
}

describe('sign-in session events (^session-events)', () => {
  it('advertises sid in OIDC discovery and scopes sid per device credential and site', async () => {
    const config = (await call(env, 'GET', '/.well-known/openid-configuration')).body;
    expect(config.claims_supported).toContain('sid');

    const [phone, laptop] = [await browserDevice('Phone'), await browserDevice('Laptop')];
    const phoneCronly1 = await signInAs(phone.as, 'cronly.org');
    const phoneCronly2 = await signInAs(phone.as, 'cronly.org');
    const phoneHashbin = await signInAs(phone.as, 'hashbin.org');
    const laptopCronly = await signInAs(laptop.as, 'cronly.org');

    expect(phoneCronly1.id.sid).toMatch(/^sid_[0-9A-HJKMNP-TV-Z]{16}$/);
    expect(phoneCronly1.access.sid).toBe(phoneCronly1.id.sid);
    expect(phoneCronly1.info.sid).toBe(phoneCronly1.id.sid);
    // Repeat sign-in from the same device to the same site keeps the same sid; other sites and devices differ.
    expect(phoneCronly2.id.sid).toBe(phoneCronly1.id.sid);
    expect(phoneHashbin.id.sid).not.toBe(phoneCronly1.id.sid);
    expect(laptopCronly.id.sid).not.toBe(phoneCronly1.id.sid);

    // Non-device sessions (Clerk / LocalDev) carry no sid.
    const sessionSignIn = await signInAs((m, p, o) => call(env, m, p, { auth: 'alice', ...o }), 'cronly.org');
    expect(sessionSignIn.id.sid).toBeUndefined();
    expect(sessionSignIn.info.sid).toBeUndefined();

    // createOidcClient returns sid directly in verified claims.
    const oidc = createOidcClient({ clientId: 'cronly.org', redirectUri: 'https://cronly.org/auth/dba/callback', issuer: ORIGIN, fetch: (u, i) => worker.fetch(new Request(u, i), env) });
    const { url, state } = await oidc.begin({ scope: 'openid' });
    const params = Object.fromEntries(new URL(url).searchParams);
    const consent = await phone.as('POST', '/oauth/authorize', { body: { ...params, approve: true } });
    const claims = await oidc.finish(new URL(consent.body.redirect).searchParams, state);
    expect(claims.sid).toBe(phoneCronly1.id.sid);
  });

  it('sends sessions.revoked only for the revoked device, leaving other devices alone', async () => {
    await setHook('cronly.org', 'https://cronly.org/dba/events');
    await setHook('hashbin.org', 'https://hashbin.org/dba/events');
    const [phone, laptop] = [await browserDevice('Phone'), await browserDevice('Laptop')];
    const phoneCronly = await signInAs(phone.as, 'cronly.org');
    const phoneHashbin = await signInAs(phone.as, 'hashbin.org');
    await signInAs(laptop.as, 'cronly.org');

    await laptop.as('POST', `/api/v1/devices/${phone.id}/revoke`, { body: {} });
    expect(sent).toHaveLength(0);
    await runAlarms(env);

    expect(sent).toHaveLength(2);
    const toCronly = sent.find(e => e.url === 'https://cronly.org/dba/events');
    const toHashbin = sent.find(e => e.url === 'https://hashbin.org/dba/events');
    expect(await verifierFor('cronly.org').handleEvent(toCronly.body)).toMatchObject({
      ok: true, type: 'sessions.revoked', duplicate: false,
      payload: { aud: 'cronly.org', sessions: [{ sid: phoneCronly.id.sid, sub: 'alice', revoked_at: expect.any(Number) }] }
    });
    expect(await verifierFor('hashbin.org').handleEvent(toHashbin.body)).toMatchObject({
      ok: true, type: 'sessions.revoked', duplicate: false,
      payload: { aud: 'hashbin.org', sessions: [{ sid: phoneHashbin.id.sid, sub: 'alice', revoked_at: expect.any(Number) }] }
    });
  });

  it('batches multiple devices into one sessions.revoked event on revoke-all, and skips sites without webhooks', async () => {
    await setHook('cronly.org', 'https://cronly.org/dba/events');
    const [phone, laptop] = [await browserDevice('Phone'), await browserDevice('Laptop')];
    const s1 = (await signInAs(phone.as, 'cronly.org')).id.sid;
    const s2 = (await signInAs(laptop.as, 'cronly.org')).id.sid;
    await signInAs(phone.as, 'hashbin.org'); // no webhook set on hashbin.org

    await call(env, 'POST', '/api/v1/revoke-all', { auth: 'alice', body: { confirm: 'revoke-all' } });
    await runAlarms(env);

    expect(sent).toHaveLength(1);
    expect(sent[0].payload.sessions.map(s => s.sid).sort()).toEqual([s1, s2].sort());
    const account = [...env.ACCOUNTS.objects.values()].find(o => o.storage.rows.has(`cred:${phone.cid}`));
    expect(account.storage.rows.has(`outbox:${phone.cid}`)).toBe(false);
  });

  it('keeps sid across key rotation without revoking, and sends sessions.revoked once finally revoked', async () => {
    await setHook('cronly.org', 'https://cronly.org/dba/events');
    const phone = await browserDevice('Phone');
    const before = await signInAs(phone.as, 'cronly.org');

    const next = await newDevice();
    const keyProof = await signJws({ typ: 'dba-rotate+jwt', jwk: next.publicJwk }, { cid: phone.cid, iat: Math.floor(Date.now() / 1000) }, next.privateKey);
    const rotated = await phone.as('POST', `/api/v1/credentials/${phone.cid}/renew`, { body: { new_key_proof: keyProof } });
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200);
    await runAlarms(env);
    expect(sent).toHaveLength(0);

    const asRotated = asDevice(env, next, rotated.body.credential);
    const after = await signInAs(asRotated, 'cronly.org');
    expect(after.id.sid).toBe(before.id.sid);

    await call(env, 'DELETE', `/api/v1/credentials/${phone.cid}`, { auth: 'alice' });
    await runAlarms(env);
    expect(sent).toHaveLength(1);
    expect(sent[0].payload).toMatchObject({ type: 'sessions.revoked', sessions: [{ sid: before.id.sid, sub: 'alice' }] });
  });

  it('emits sid and sessions.revoked for device sign-in, retrying sessions.revoked independently of credentials.revoked', async () => {
    await registerSite('portal.example', {
      sign_in_subject: 'device',
      revocation_webhook: 'https://portal.example/dba/events',
      catalog: [{ action: 'portalexample:sign-in', description: 'Sign in' }]
    });
    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['portal.example'], grants: [{ actions: ['portalexample:sign-in'] }] })).approve.body.credential;
    const { cid } = inspectCredential(credential).payload;
    const as = asDevice(env, device, credential);

    const signed = await as('POST', '/api/v1/device-sign-in', {
      body: { client_id: 'portal.example', redirect_uri: 'https://portal.example/callback', response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256' }
    });
    expect(signed.status, JSON.stringify(signed.body)).toBe(200);
    const code = new URL(signed.body.redirect).searchParams.get('code');
    const tokens = await requestToken(env, { grant_type: 'authorization_code', code, redirect_uri: 'https://portal.example/callback', client_id: 'portal.example', code_verifier: verifier });
    const id = decodeJws(tokens.body.id_token).payload;
    expect(id.sub).toMatch(/^pds_/);
    expect(id.sid).toMatch(/^sid_/);

    // Simulate an older verifier that accepts credentials.revoked (200) and rejects sessions.revoked (400).
    answer = (_url, payload) => payload.type === 'sessions.revoked' ? new Response('invalid_claims', { status: 400 }) : new Response('ok');
    await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    const account = [...env.ACCOUNTS.objects.values()].find(o => o.storage.rows.has(`cred:${cid}`));
    const realNow = Date.now;
    try {
      let t = realNow();
      for (let round = 1; round <= 4; round++) {
        Date.now = () => t;
        account.storage.alarm = null; await account.alarm();
        const entry = account.storage.rows.get(`outbox:${cid}`);
        if (round < 4) { expect(entry.hooks).toEqual([]); expect(entry.sessions).toHaveLength(1); t = entry.hook_next; }
        else expect(entry).toBeUndefined();
      }
    } finally { Date.now = realNow; }

    expect(sent.filter(e => e.type === 'credentials.revoked')).toHaveLength(1);
    const sessEvents = sent.filter(e => e.type === 'sessions.revoked');
    expect(sessEvents).toHaveLength(4);
    expect(sessEvents[0].payload.sessions).toEqual([{ sid: id.sid, sub: id.sub, revoked_at: expect.any(Number) }]);
  });

  it('caps remembered sites per device credential at SIGN_IN_SESSIONS_MAX, evicting the oldest', async () => {
    const phone = await browserDevice('Phone');
    const sites = [];
    for (let i = 0; i <= SIGN_IN_SESSIONS_MAX; i++) {
      const name = `site${i}.example`;
      await registerSite(name, { revocation_webhook: `https://${name}/hook` });
      sites.push(name);
      await signInAs(phone.as, name, `https://${name}/callback`);
    }
    await call(env, 'DELETE', `/api/v1/credentials/${phone.cid}`, { auth: 'alice' });
    await runAlarms(env);

    expect(sent).toHaveLength(SIGN_IN_SESSIONS_MAX);
    const notified = new Set(sent.map(e => e.payload.aud));
    expect(notified.has(sites[0])).toBe(false);
    for (const kept of sites.slice(1)) expect(notified.has(kept)).toBe(true);
  });
});

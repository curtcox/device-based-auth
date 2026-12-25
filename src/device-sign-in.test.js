import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ORIGIN, call, enroll, funds, meter, newDevice, runAlarms, setFunds, settle, settleTally, testEnv, worker } from '../test-utils/env.js';
import { b64u, createDeviceSessions, createProof, createVerifier, credentialDeviceKeyId, decodeJws, sha256b64u } from '../packages/verify/src/index.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { PRICES, passesFloor } from './utils/pricing.js';

// A site that signs devices in, each as its own user (spec/device-sign-in.md, ^dp-sign-in).
const SITE = 'portal.example'; const CALLBACK = `https://${SITE}/auth/dba/callback`;
const CATALOG = ['sign-in', 'login:request'].map(a => ({ action: `portal:${a}`, description: a }));
let env; const realNow = Date.now;
beforeEach(async () => {
  env = await testEnv({ DOMAIN_FETCH: async () => Response.json({ account: 'alice' }) });
  for (const who of ['alice', 'bob', 'carol']) await setFunds(env, who, 1_000_000);
  await site('POST', '/api/v1/audiences', { name: SITE, namespace: 'portal', catalog: CATALOG, redirect_uris: [CALLBACK], sign_in_subject: 'device' });
});
afterEach(() => { Date.now = realNow; });

async function site(method, path, body, auth = 'alice') {
  const result = await call(env, method, path, { auth, body });
  if (result.status >= 400) throw Object.assign(new Error(JSON.stringify(result.body)), { code: result.body.code });
  return result.body;
}
const patch = body => site('PATCH', `/api/v1/audiences/${SITE}`, body);
const grant = async (owner, device, grants = [{ actions: ['portal:sign-in'] }], aud = [SITE]) => (await enroll(env, owner, device, { aud, grants })).approve.body;

/** Ask as the device; exchange the code when there is one. */
async function signIn(device, credential, extra = {}) {
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const body = { client_id: SITE, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', state: 'st', nonce: 'n1', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', ...extra };
  const asked = await call(env, 'POST', '/api/v1/device-sign-in', { body, headers: await device.headers('POST', '/api/v1/device-sign-in', credential) });
  if (!asked.body.redirect) return { status: asked.status, ...asked.body };
  const back = new URL(asked.body.redirect); const code = back.searchParams.get('code');
  expect([back.searchParams.get('state'), back.searchParams.get('iss')]).toEqual(['st', ORIGIN]);
  if (!code) return { denied: asked.body.denied, message: back.searchParams.get('error_description') };
  const form = { grant_type: 'authorization_code', code, redirect_uri: body.redirect_uri, client_id: body.client_id, code_verifier: verifier };
  const token = await call(env, 'POST', '/oauth/token', { body: new URLSearchParams(form).toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  return { claims: decodeJws(token.body.id_token).payload, access_token: token.body.access_token };
}

describe('device sign-in', () => {
  it('signs a device in as itself, whichever account issued its credential', async () => {
    const laptop = await newDevice(); const held = await grant('alice', laptop);
    const { claims, access_token } = await signIn(laptop, held.credential);
    expect(claims).toMatchObject({ sub: expect.stringMatching(/^pds_[\w-]{43}$/), aud: SITE, nonce: 'n1', amr: ['dba_device'], acr: 'urn:devicebasedauth.org:acr:session', acct: 'alice', cid: held.cid, device_name: 'Test device' });
    expect(claims.home).toBeUndefined();
    expect((await call(env, 'GET', '/oauth/userinfo', { headers: { Authorization: `Bearer ${access_token}` } })).body).toMatchObject({ sub: claims.sub, acct: 'alice' });
    // The same device, let in by another account, is the same user; another device is another.
    expect((await signIn(laptop, (await grant('bob', laptop)).credential)).claims).toMatchObject({ sub: claims.sub, acct: 'bob' });
    const other = await newDevice();
    expect((await signIn(other, (await grant('alice', other)).credential)).claims.sub).not.toBe(claims.sub);
    // The id says nothing a site could look up: it is not the key id, and the record does not show its key.
    expect(JSON.stringify(claims)).not.toContain(credentialDeviceKeyId(decodeJws(held.credential).payload));
    expect((await call(env, 'GET', `/api/v1/audiences/${SITE}`)).body).toMatchObject({ sign_in_subject: 'device' });
  });

  it('signs in only the device the site named, by its id there (^ra-site)', async () => {
    const [laptop, phone] = [await newDevice(), await newDevice()];
    const [mine, other] = [(await grant('alice', laptop)).credential, (await grant('alice', phone)).credential];
    const { sub } = (await signIn(laptop, mine)).claims;
    const claims = JSON.stringify({ id_token: { sub: { essential: true, value: sub } } });
    expect((await signIn(laptop, mine, { claims })).claims.sub).toBe(sub);
    expect(await signIn(phone, other, { claims })).toEqual({ denied: 'device_mismatch', message: `${SITE} asked for another device` });
  });

  it('names a device differently at each site', async () => {
    const laptop = await newDevice(); const first = (await signIn(laptop, (await grant('alice', laptop)).credential)).claims.sub;
    const there = { client_id: 'other.example', redirect_uri: 'https://other.example/cb' };
    await site('POST', '/api/v1/audiences', { name: there.client_id, namespace: 'other', catalog: [{ action: 'other:sign-in', description: 'x' }], redirect_uris: [there.redirect_uri], sign_in_subject: 'device' });
    const { credential } = await grant('alice', laptop, [{ actions: ['other:sign-in'] }], [there.client_id]);
    const { sub } = (await signIn(laptop, credential, there)).claims;
    expect(sub).toMatch(/^pds_/); expect(sub).not.toBe(first);
  });

  it('needs the sign-in action itself, with its constraints', async () => {
    const phone = await newDevice();
    expect(await signIn(phone, (await grant('alice', phone, [{ actions: ['portal:login:request'] }])).credential)).toMatchObject({ denied: 'forbidden', message: expect.stringContaining('may not sign in') });
    const later = await newDevice(); const soon = Math.floor(Date.now() / 1000) + 3600;
    expect((await signIn(later, (await grant('alice', later, [{ actions: ['portal:sign-in'], when: { not_before: soon } }])).credential)).denied).toBe('forbidden');
    const once = await newDevice(); const { credential } = await grant('alice', once, [{ actions: ['portal:sign-in'], limits: { uses: { count: 1, per: 'day' } } }]);
    expect((await signIn(once, credential)).claims).toBeTruthy();
    expect(await signIn(once, credential)).toMatchObject({ denied: 'forbidden', message: expect.stringContaining('usage_limit_reached') });
  });

  it('waits for the grant\'s gates, and says how they passed', async () => {
    const laptop = await newDevice(); const { credential } = await grant('alice', laptop, [{ actions: ['portal:sign-in'], require: { gates: [{ any: ['owner'], timeout_s: 120 }] } }]);
    const gated = 'urn:devicebasedauth.org:acr:gated';
    const waiting = await signIn(laptop, credential, { acr_values: gated });
    expect(waiting).toMatchObject({ pending: true, gate_request: { id: expect.any(String), retry_after: expect.any(Number) } });
    expect((await signIn(laptop, credential)).gate_request.id).toBe(waiting.gate_request.id);
    await site('POST', `/api/v1/gate-requests/${waiting.gate_request.id}/answer`, { gate: 'owner', decision: 'allow' });
    expect((await signIn(laptop, credential, { acr_values: gated })).claims).toMatchObject({ acr: gated, dba_gates: [{ kind: 'owner', by: 'answer' }] });
    const plain = await newDevice();
    expect((await signIn(plain, (await grant('alice', plain)).credential, { acr_values: gated })).denied).toBe('acr_not_met');
  });

  it('obeys the site: who may let devices in, and the gates it wants', async () => {
    const laptop = await newDevice(); const { credential } = await grant('bob', laptop);
    await patch({ grantable_by: 'owner' });
    expect((await signIn(laptop, credential)).denied).toBe('grantor_not_accepted');
    await patch({ grantable_by: 'any', catalog: [{ ...CATALOG[0], gates: { require: true } }] });
    expect(await signIn(laptop, credential)).toMatchObject({ denied: 'forbidden', message: expect.stringContaining('gate_required') });
  });

  it('refuses a revoked device, the wrong kind of sign-in, and other sites\' credentials', async () => {
    const laptop = await newDevice(); const held = await grant('alice', laptop);
    await site('DELETE', `/api/v1/credentials/${held.cid}`);
    expect(await signIn(laptop, held.credential)).toMatchObject({ status: 401, code: 'revoked' });
    const elsewhere = await newDevice();
    expect(await signIn(elsewhere, (await enroll(env, 'alice', elsewhere)).approve.body.credential)).toMatchObject({ status: 403, code: 'wrong_audience' });
    const body = { client_id: SITE, redirect_uri: CALLBACK, response_type: 'code', scope: 'openid', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', approve: true };
    expect((await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body })).body.code).toBe('device_sign_in');
    expect((await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { ...body, approve: false } })).body.redirect).toContain('access_denied');
    const fresh = await newDevice(); const ok = (await grant('alice', fresh)).credential;
    expect(await signIn(fresh, ok, { redirect_uri: 'https://evil.example/' })).toMatchObject({ status: 400, code: 'invalid_redirect_uri' });
    expect(await signIn(fresh, ok, { code_challenge: undefined })).toMatchObject({ status: 400, code: 'invalid_request' });
    await patch({ sign_in_subject: 'account' });
    expect(await signIn(fresh, ok)).toMatchObject({ status: 409, code: 'account_sign_in' });
    expect((await call(env, 'POST', '/api/v1/device-sign-in', { auth: 'alice', body })).status).toBe(403);
  });

  it('keeps the setting and what it needs together', async () => {
    await expect(patch({ catalog: [CATALOG[1]] })).rejects.toMatchObject({ code: 'invalid_sign_in_subject' });
    await expect(patch({ sign_in_gates: { require: true } })).rejects.toMatchObject({ code: 'invalid_sign_in_subject' });
    await expect(patch({ sign_in_subject: 'user' })).rejects.toMatchObject({ code: 'invalid_sign_in_subject' });
    await patch({ sign_in_subject: 'account' });
    await patch({ catalog: [CATALOG[1]], sign_in_gates: { require: true } });
    await expect(patch({ sign_in_subject: 'device' })).rejects.toMatchObject({ code: 'invalid_sign_in_subject' });
  });

  it('charges the site login_device, within its counted worst case', async () => {
    let t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
    const m = meter(env); const laptop = await newDevice(); const { credential } = await grant('bob', laptop, [{ actions: ['portal:sign-in'], limits: { uses: { count: 9, per: 'day' } } }]);
    await signIn(laptop, credential);
    t += 86400000; await settleTally(env); await settle(env);
    const [site, issuer] = [await funds(env, 'alice'), await funds(env, 'bob')]; m.reset();
    expect((await signIn(laptop, credential)).claims).toBeTruthy();
    const got = m.read();
    expect([site - await funds(env, 'alice'), issuer - await funds(env, 'bob')]).toEqual([PRICES.login_device, 0]);
    // Later: the code's and the decision row's deletes.
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.login_device.doRequests);
    expect(got.rowWrites + 2).toBeLessThanOrEqual(OPERATIONS.login_device.rowWrites);
    expect(passesFloor('login_device')).toBe(true);
  });

  it('gives a site that takes signed requests a session of the device\'s own (createDeviceSessions)', async () => {
    let t = Date.now(); Date.now = () => t;
    const laptop = await newDevice(); const held = await grant('bob', laptop); const url = `https://${SITE}/session`;
    const verifier = createVerifier({ audience: SITE, issuer: ORIGIN, fetch: (u, init) => worker.fetch(new Request(u, init), env, { waitUntil() {} }) });
    const sessions = createDeviceSessions({ verifier, namespace: 'portal' });
    const ask = async (device, credential) => new Request(url, { method: 'POST', headers: { Authorization: `DBA ${credential}`, DPoP: await createProof({ ...device, method: 'POST', url, credential }) } });
    const { ok, session } = await sessions.start(await ask(laptop, held.credential));
    expect([ok, session.user, session.account]).toEqual([true, credentialDeviceKeyId(decodeJws(held.credential).payload), 'bob']);
    expect(await sessions.check(JSON.parse(JSON.stringify(session)))).toMatchObject({ ok: true, user: session.user });
    const phone = await newDevice();
    expect(await sessions.start(await ask(phone, (await grant('alice', phone, [{ actions: ['portal:login:request'] }])).credential))).toMatchObject({ ok: false, status: 403, code: 'forbidden' });
    await site('DELETE', `/api/v1/credentials/${held.cid}`, undefined, 'bob');
    await runAlarms(env); // publishes the status list
    t += 901000; // past the verifier's copy of it
    expect(await sessions.check(session)).toMatchObject({ ok: false, code: 'revoked' });
  });
});

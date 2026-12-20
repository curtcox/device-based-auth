// Device key ids (todo/device_principals.md DP1, spec/credential.md §3 `dk`): one id per device,
// kept through rotation and across accounts, with no ownership claim.
import { describe, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/credential.js';
import { signJws } from '../packages/verify/src/jose.js';
import { deviceKeyId, credentialDeviceKeyId } from '../packages/verify/src/device-key.js';

async function setup() {
  const env = await testEnv();
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 5000000 } });
  return env;
}

/** Rotate `holder`'s credential to a new key; returns the new device and credential. */
async function rotate(env, holder, credential) {
  const { cid } = inspectCredential(credential).payload;
  const path = `/api/v1/credentials/${cid}/renew`;
  const next = await newDevice();
  const keyProof = await signJws({ typ: 'dba-rotate+jwt', jwk: next.publicJwk }, { cid, iat: Math.floor(Date.now() / 1000) }, next.privateKey);
  const rotated = await call(env, 'POST', path, { headers: await holder.headers('POST', path, credential), body: { new_key_proof: keyProof } });
  expect(rotated.status).toBe(200);
  return { device: next, credential: rotated.body.credential };
}

/** Start an enrollment signed by `device`, optionally presenting a prior credential, and approve it as `owner`. */
async function enrollWith(env, owner, device, prior) {
  const start = await call(env, 'POST', '/api/v1/enrollments', { body: { request: await device.enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], device: { name: 'Laptop', kind: 'cli' }, ...(prior ? { prior_credential: prior } : {}) }) } });
  if (start.status !== 200) return start;
  return call(env, 'POST', '/api/v1/enrollments/approve', { auth: owner, body: { request: start.body.request } });
}

describe('device key ids', () => {
  it('names the first key, and survives renewal, rotation and access tokens', async () => {
    const env = await setup();
    const device = await newDevice();
    const first = (await enroll(env, 'bob', device)).approve.body.credential;
    const dk = inspectCredential(first).payload.dk;
    expect(dk).toBe(deviceKeyId(device.jkt));
    const { cid } = inspectCredential(first).payload;
    const path = `/api/v1/credentials/${cid}/renew`;
    const renewed = (await call(env, 'POST', path, { headers: await device.headers('POST', path, first), body: {} })).body.credential;
    expect(inspectCredential(renewed).payload.dk).toBe(dk);
    const after = await rotate(env, device, renewed);
    const rotated = inspectCredential(after.credential).payload;
    expect(rotated.cnf.jkt).toBe(after.device.jkt);
    expect(rotated.dk).toBe(dk);
    const token = (await call(env, 'POST', '/api/v1/token', { headers: await after.device.headers('POST', '/api/v1/token', after.credential), body: { audience: 'hashbin.org' } })).body.access_token;
    expect(inspectCredential(token).payload.dk).toBe(dk);
  });

  it('keeps the id in another account when the device presents its current credential, owner or not', async () => {
    const env = await setup();
    const device = await newDevice();
    const first = (await enroll(env, 'bob', device)).approve.body.credential;
    const dk = inspectCredential(first).payload.dk;
    const after = await rotate(env, device, first);
    // Without the prior credential the new key starts its own id; with it, the device keeps its id.
    expect(inspectCredential((await enrollWith(env, 'alice', after.device)).body.credential).payload.dk).toBe(deviceKeyId(after.device.jkt));
    const linked = inspectCredential((await enrollWith(env, 'alice', after.device, after.credential)).body.credential).payload;
    expect(linked).toMatchObject({ acct: 'alice', dk });
    // Nothing about Bob's account travels with it.
    expect(JSON.stringify(linked)).not.toContain('"bob"');
    expect(credentialDeviceKeyId(linked)).toBe(dk);
  });

  it('refuses a prior credential for another key, a superseded one, or a revoked one', async () => {
    const env = await setup();
    const device = await newDevice();
    const first = (await enroll(env, 'bob', device)).approve.body.credential;
    const other = await newDevice();
    expect((await enrollWith(env, 'alice', other, first)).body.code).toBe('invalid_prior_credential');
    expect((await enrollWith(env, 'alice', device, 'not a credential')).body.code).toBe('invalid_prior_credential');
    // After a rotation the old version names the old key: the new key cannot present it.
    const after = await rotate(env, device, first);
    expect((await enrollWith(env, 'alice', after.device, first)).body.code).toBe('invalid_prior_credential');
    // A revoked credential is refused when the enrollment is approved, before anything is charged.
    const { cid } = inspectCredential(after.credential).payload;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'bob' })).status).toBe(200);
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect(await enrollWith(env, 'alice', after.device, after.credential)).toMatchObject({ status: 409, body: { code: 'invalid_prior_credential' } });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });
});

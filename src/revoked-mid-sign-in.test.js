// Several devices of one account at a site (^md-side-by-side): revoking one ends the sign-in it was
// in the middle of, whose code a site could otherwise still redeem, and leaves the others' alone.
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, newDevice, ORIGIN } from '../test-utils/env.js';
import { asDevice } from '../test-utils/signup.js';
import { softAuthenticator } from '../test-utils/authenticator.js';
import { answerChallenge } from './services/webauthn.js';
import { sha256b64u } from '../packages/verify/src/index.js';

const verifier = 'v'.repeat(50);
let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

/** A browser of alice's, signed in as a device. */
async function browserOf(name) {
  const device = await newDevice();
  const request = await device.enrollRequest({ aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], device: { name, kind: 'browser' } });
  const started = await call(env, 'POST', '/api/v1/enrollments', { body: { request } });
  const issued = await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: started.body.request } });
  expect(issued.status, JSON.stringify(issued.body)).toBe(200);
  return { as: asDevice(env, device, issued.body.credential), id: issued.body.device_id };
}

/** What confirms, with a passkey of alice's, that it is the owner at a device. */
async function ownersPasskey() {
  const passkey = await softAuthenticator();
  const { body: gate } = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webauthn', label: 'Passkey' } });
  await call(env, 'POST', `/api/v1/gates/${gate.id}/activate`, { auth: 'alice', body: { registration: await passkey.register(gate.setup.public_key, ORIGIN) } });
  return async ({ as }) => {
    const { body: { gate_request: { id, factors } } } = await as('POST', '/api/v1/session/reverify', { body: {} });
    const challenge = await answerChallenge({ requestId: id, entry: 0, decision: 'allow', salt: factors.salt });
    const { body } = await as('POST', '/api/v1/session/reverify', { body: { gate: gate.id, webauthn: await passkey.assert({ challenge, rpId: factors.rp_id }, ORIGIN) } });
    expect(body.status, JSON.stringify(body)).toBe('reverified');
  };
}

/** The device agrees to a sign-in; returns what redeems its code. */
async function signsIn({ as }, asking) {
  const { status, body } = await as('POST', '/oauth/authorize', { body: { response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true, ...asking } });
  expect(status, JSON.stringify(body)).toBe(200);
  const code = new URL(body.redirect).searchParams.get('code');
  return () => call(env, 'POST', '/oauth/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: asking.redirect_uri, client_id: asking.client_id, code_verifier: verifier }).toString() });
}

describe('revoking a device in the middle of a sign-in', () => {
  it('refuses its code at a site, and takes the other device\'s', async () => {
    const asking = { client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', scope: 'openid' };
    const [phone, laptop] = [await browserOf('Phone'), await browserOf('Laptop')];
    const [phoneCode, laptopCode] = [await signsIn(phone, asking), await signsIn(laptop, asking)];
    expect((await laptop.as('POST', `/api/v1/devices/${phone.id}/revoke`, { body: {} })).status).toBe(200);
    expect((await phoneCode()).body.error).toBe('invalid_grant');
    expect((await laptopCode()).body.id_token).toBeTruthy();
  });

  it('refuses the code of an app it was connecting', async () => {
    const redirect_uri = 'https://agent.example/oauth/callback';
    const { body: { client_id } } = await call(env, 'POST', '/oauth/register', { body: { client_name: 'Agent', redirect_uris: [redirect_uri] } });
    const asking = { client_id, redirect_uri, scope: 'credentials:read', resource: `${ORIGIN}/mcp` };
    const confirm = await ownersPasskey();
    const connect = async name => {
      const device = await browserOf(name);
      await confirm(device);
      return { device, redeem: await signsIn(device, asking) };
    };
    const [phone, laptop] = [await connect('Phone'), await connect('Laptop')];
    await laptop.device.as('POST', `/api/v1/devices/${phone.device.id}/revoke`, { body: {} });
    expect((await phone.redeem()).body.error).toBe('invalid_grant');
    expect((await laptop.redeem()).body.access_token).toBeTruthy();
  });
});

import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { verifyClerkSession } from './clerk.js';

// Clerk's own verifier, on tokens signed as Clerk signs them: other tests replace it with
// CLERK_VERIFY_TOKEN, so only these notice an update to @clerk/backend that changes what it accepts.
const ORIGIN = 'https://devicebasedauth.org';
const env = { APP_ORIGIN: ORIGIN, CLERK_SECRET_KEY: 'sk_test_unit' };
const SESSION_CATEGORY = 'cl_B7d4PD111AAA';
const RSA = { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' };
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
let keys; let otherKeys; let jwksRequests;

beforeAll(async () => {
  [keys, otherKeys] = await Promise.all([1, 2].map(() => crypto.subtle.generateKey(RSA, true, ['sign', 'verify'])));
});
beforeEach(async () => {
  const jwk = { ...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'ins_unit', use: 'sig', alg: 'RS256' };
  jwksRequests = [];
  vi.stubGlobal('fetch', async (input, init) => {
    const request = new Request(input, init);
    jwksRequests.push({ url: request.url, authorization: request.headers.get('authorization') });
    return Response.json({ keys: [jwk] });
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A session token as Clerk issues it; an undefined claim or header is left out. */
async function sessionToken({ header = {}, claims = {}, signer = keys } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const signed = `${encode({ alg: 'RS256', typ: 'JWT', kid: 'ins_unit', cat: SESSION_CATEGORY, ...header })}.${encode({
    iss: 'https://clerk.devicebasedauth.org', sub: 'user_1', sid: 'sess_1', azp: ORIGIN, iat: now - 5, nbf: now - 15, exp: now + 60, fva: [3, -1], ...claims })}`;
  return `${signed}.${Buffer.from(await crypto.subtle.sign(RSA.name, signer.privateKey, Buffer.from(signed))).toString('base64url')}`;
}
const refused = { status: 401, code: 'invalid_auth' };

it('accepts a session token this site asked for, checked with the key Clerk publishes', async () => {
  expect(await verifyClerkSession(env, await sessionToken())).toMatchObject({ sub: 'user_1', sid: 'sess_1', fva: [3, -1] });
  expect(jwksRequests).toEqual([{ url: 'https://api.clerk.com/v1/jwks', authorization: 'Bearer sk_test_unit' }]);
});

it('refuses a token for another site, or one that does not say which', async () => {
  await expect(verifyClerkSession(env, await sessionToken({ claims: { azp: 'https://evil.example' } }))).rejects.toMatchObject(refused);
  await expect(verifyClerkSession(env, await sessionToken({ claims: { azp: undefined } }))).rejects.toMatchObject(refused);
});

it('refuses an expired token, a wrong signature and a token that is not a session', async () => {
  const past = Math.floor(Date.now() / 1000) - 600;
  await expect(verifyClerkSession(env, await sessionToken({ claims: { iat: past - 60, nbf: past - 60, exp: past } }))).rejects.toMatchObject(refused);
  await expect(verifyClerkSession(env, await sessionToken({ signer: otherKeys }))).rejects.toMatchObject(refused);
  await expect(verifyClerkSession(env, await sessionToken({ header: { cat: undefined } }))).rejects.toMatchObject(refused);
  await expect(verifyClerkSession(env, await sessionToken({ claims: { sid: undefined } }))).rejects.toMatchObject(refused);
  await expect(verifyClerkSession(env, 'not-a-token')).rejects.toMatchObject(refused);
});

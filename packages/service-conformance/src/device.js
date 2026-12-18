// A device as spec/credential.md describes one: a P-256 key that never leaves it, an enrollment
// request signed by that key, and requests signed with a DPoP proof per request.
import { generateKeyPair, exportPublicJwk, jwkThumbprint, signJws, createProof } from '../../verify/src/index.js';
import { check, describe } from './context.js';

/** A new device key. The private key is not extractable. */
export async function newDevice() {
  const { privateKey, publicKey } = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(publicKey);
  return { privateKey, publicJwk, jkt: await jwkThumbprint(publicJwk), credential: null };
}

/** The signed enrollment request (`typ: dba-enroll+jwt`, the public key in the header). */
export const enrollmentRequest = (device, payload) => signJws({ typ: 'dba-enroll+jwt', jwk: device.publicJwk }, { iat: Math.floor(Date.now() / 1000), ...payload }, device.privateKey);

/** Authorization and DPoP headers for one request. */
export async function signedHeaders(ctx, device, method, path, { nonce, credential = device.credential } = {}) {
  return { Authorization: `DBA ${credential}`, DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method, url: ctx.url(path), credential, nonce }) };
}

/**
 * A signed call. A `401 use_dpop_nonce` is answered once with a new proof carrying the nonce from
 * the DPoP-Nonce header (RFC 9449 §8), as every client of the service must.
 */
export async function deviceCall(ctx, device, method, path, { body, headers = {} } = {}) {
  let response = await ctx.call(method, path, { body, headers: { ...headers, ...(await signedHeaders(ctx, device, method, path)) } });
  if (response.status === 401 && response.body?.code === 'use_dpop_nonce') {
    const nonce = response.headers.get('DPoP-Nonce');
    check(nonce, `${method} ${path}: 401 use_dpop_nonce without a DPoP-Nonce header`);
    response = await ctx.call(method, path, { body, headers: { ...headers, ...(await signedHeaders(ctx, device, method, path, { nonce })) } });
  }
  return response;
}

/**
 * Enroll `device` for `owner`: start, approve as the owner, then collect the credential by polling,
 * as a device would. Returns the start and poll responses; sets device.credential.
 */
export async function enrollAndApprove(ctx, owner, device, { aud = ['devicebasedauth.org'], grants = [{ actions: ['dba:credentials:read'] }], name = 'Conformance device' } = {}) {
  const request = await enrollmentRequest(device, { aud, grants, device: { name, kind: 'cli' } });
  const start = await ctx.call('POST', '/api/v1/enrollments', { body: { request } });
  check(start.status === 200, `POST /api/v1/enrollments: ${describe(start)}`);
  const approve = await ctx.call('POST', '/api/v1/enrollments/approve', { auth: owner.authorization, body: { request: start.body.request } });
  check(approve.status === 200, `POST /api/v1/enrollments/approve: ${describe(approve)}`);
  const poll = await ctx.call('GET', start.body.poll_url);
  check(poll.status === 200 && poll.body.status === 'approved' && typeof poll.body.credential === 'string', `polling an approved enrollment: ${describe(poll)}`);
  device.credential = poll.body.credential;
  return { start, approve, poll };
}

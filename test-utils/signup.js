/**
 * Helpers for tests of paid accounts without Clerk (task B9). Money lives in tally (tally
 * DECISIONS T14): sign-up opens a payment through the fake tally's sign-up route, and
 * `env.TALLY.paySignup()` does what tally's webhook does when it is paid.
 */
import { expect } from 'vitest';
import { testEnv, call, ORIGIN } from './env.js';
import { rpc } from '../src/utils/rpc.js';
import { createProof } from '../packages/verify/src/index.js';

/** Production with tally configured and every CLERK_* variable unset. */
export async function clerkFreeEnv(overrides = {}) {
  const env = await testEnv({ ENVIRONMENT: 'production', LAUNCH_APPROVED: 'true', ...overrides });
  // Production brakes the free paths until the cost monitor has a fresh report.
  await rpc(env.SAFETY, 'global', 'record', { report: { checked_at: Date.now(), brake: false } });
  expect(Object.keys(env).filter(name => name.startsWith('CLERK_'))).toEqual([]);
  return { env, tally: env.TALLY };
}

/** Start a sign-up for `device`. */
export async function startSignup(env, device, { credit = 2000, payload = {}, accept = true } = {}) {
  return call(env, 'POST', '/api/v1/signup', { body: { request: await device.enrollRequest({ device: { name: 'Laptop browser', kind: 'browser' }, ...payload }), credit_cents: credit, accept_terms: accept } });
}

/** Ask to complete a sign-up, proving `key` (normally the signing-up device) with a DPoP proof bound to the ticket. */
export async function completeSignup(env, key, ticket) {
  const path = '/api/v1/signup/complete';
  const proof = await createProof({ privateKey: key.privateKey, publicJwk: key.publicJwk, method: 'POST', url: `${ORIGIN}${path}`, credential: ticket });
  return call(env, 'POST', path, { body: { ticket }, headers: { DPoP: proof } });
}

/** A whole sign-up: start, tally's paid webhook, complete. Returns { account, credential }. */
export async function signUp(env, _tally, device, options) {
  const started = await startSignup(env, device, options);
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  env.TALLY.paySignup();
  const done = await completeSignup(env, device, started.body.ticket);
  expect(done.body.status, JSON.stringify(done.body)).toBe('complete');
  return { account: done.body.account, credential: done.body.credential };
}

/** Calls as this device; like the SDK and CLI, it sends once more with the nonce when an account object that just started asks for one. */
export const asDevice = (env, device, credential) => async (method, path, options = {}) => {
  const send = async nonce => call(env, method, path, { ...options, headers: { ...(options.headers || {}), ...(await device.headers(method, path, credential, nonce)) } });
  const first = await send();
  return first.status === 401 && first.body?.code === 'use_dpop_nonce' ? send(first.body.dpop_nonce) : first;
};

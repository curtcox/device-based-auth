import { it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settleTally, requestToken, newDevice, enroll } from '../test-utils/env.js';
import { asDevice } from '../test-utils/signup.js';
import { sha256b64u, b64u } from '../packages/verify/src/index.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { passesFloor } from './utils/pricing.js';

// A sign-in timed by the user's latency rule (done/signin_latency.md) measured against
// login_timed's counted worst case, as in src/cost-counts.test.js, whose harness this repeats.
const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  env = await testEnv(); m = meter(env);
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

async function measured(op) {
  await op();
  t += DAY; await settleTally(env); m.reset();
  const result = await op();
  return { ...m.read(), result };
}

/** Within the counted worst case, with what it does later (compaction deletes, an alarm). */
const within = (op, got, laterRequests = 0, laterRows = 0) => {
  expect(got.doRequests + laterRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
  expect(got.rowWrites + laterRows, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
};

it('login timed by a sign-in latency rule (done/signin_latency.md): one 401, one sample, at most 2', async () => {
  expect((await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { net: { audiences: { 'cronly.org': { client: { latency: { max_rtt_ms: 1000, samples: 2 } } } } } } })).status).toBe(200);
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const redirect_uri = 'https://cronly.org/auth/dba/callback';
  const body = { client_id: 'cronly.org', redirect_uri, response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true, rtt_key: 'k'.repeat(22) };
  within('login_timed', await measured(async () => {
    const first = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body });
    const next = await call(env, 'POST', '/api/v1/rtt', { body: { key: body.rtt_key, nonce: first.body.rtt_nonce } });
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { ...body, rtt_nonce: next.body.nonce } });
    return requestToken(env, { grant_type: 'authorization_code', code: new URL(approved.body.redirect).searchParams.get('code'), redirect_uri, client_id: 'cronly.org', code_verifier: verifier });
  }), 1, 0);
});

it('device-backed login recording a new site sid fits inside login counts (^session-events)', async () => {
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body.credential;
  const as = asDevice(env, device, credential);
  const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await sha256b64u(verifier);
  let i = 0;
  // Warm up on cronly.org, then measure a first sign-in to hashbin.org (which writes cred.sign_ins).
  within('login', await measured(async () => {
    const client_id = i++ === 0 ? 'cronly.org' : 'hashbin.org';
    const redirect_uri = `https://${client_id}/auth/dba/callback`;
    const approved = await as('POST', '/oauth/authorize', { body: { client_id, redirect_uri, response_type: 'code', scope: 'openid', code_challenge: challenge, code_challenge_method: 'S256', approve: true } });
    return requestToken(env, { grant_type: 'authorization_code', code: new URL(approved.body.redirect).searchParams.get('code'), redirect_uri, client_id, code_verifier: verifier });
  }), 1, 0);
});

it('login_timed keeps its price above the floor', () => {
  expect(passesFloor('login_timed')).toBe(true);
});

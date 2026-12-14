import { it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { decodeJws, sha256b64u } from '../packages/verify/src/index.js';
import { gateHelpers } from '../test-utils/gates.js';

// Sign-in latency (done/signin_latency.md): a site's sign-in rule may limit the round trip, timed
// with RTT nonces bound to the consent page's key and address; at most 2 samples.

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { phoneGate } = gateHelpers(() => env);

const redirect_uri = 'https://cronly.org/auth/dba/callback';
const key = 'k'.repeat(22);
const from = ip => ({ headers: { 'CF-Connecting-IP': ip }, cf: { country: 'US' } });
const put = body => call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body });
const rule = client => put({ net: { audiences: { 'cronly.org': { client } } } });

async function authorize(extra = {}, ip = '203.0.113.7') {
  const verifier = 'v'.repeat(43);
  const body = { client_id: 'cronly.org', redirect_uri, response_type: 'code', scope: 'openid', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true, rtt_key: key, ...extra };
  const consent = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body, ...from(ip) });
  const code = consent.body.redirect && new URL(consent.body.redirect).searchParams.get('code');
  if (!code) return consent;
  const form = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri, client_id: 'cronly.org', code_verifier: verifier });
  const token = await call(env, 'POST', '/oauth/token', { body: form.toString(), headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });
  if (!token.body.id_token) throw new Error(JSON.stringify(token.body));
  return { ...consent, id_token: decodeJws(token.body.id_token).payload };
}
const sample = (nonce, ip = '203.0.113.7', k = key) => call(env, 'POST', '/api/v1/rtt', { body: { key: k, nonce }, ...from(ip) });

it('validates latency in sign-in rules: at most 2 samples, not in the dashboard rule', async () => {
  expect((await rule({ latency: { max_rtt_ms: 100, samples: 3 } })).body.code).toBe('invalid_net');
  expect((await rule({ latency: { max_rtt_ms: 100, reuse_s: 10 } })).body.code).toBe('invalid_net');
  expect((await put({ net: { dashboard: { client: { latency: { max_rtt_ms: 100 } } } } })).body.code).toBe('invalid_net');
  expect((await rule({ latency: { max_rtt_ms: 100 } })).status).toBe(200);
  expect((await call(env, 'GET', '/api/v1/settings/sign-in-gates', { auth: 'alice' })).body.net.audiences['cronly.org']).toEqual({ client: { latency: { max_rtt_ms: 100, samples: 1 } } });
});

it('times a sign-in: a 401 nonce, sent back in time, passes with rtt_ms in the ID token', async () => {
  expect((await rule({ addresses: { cidrs: ['203.0.113.0/24'] }, latency: { max_rtt_ms: 80 } })).status).toBe(200);
  const first = await authorize();
  expect(first.status).toBe(401);
  expect(first.body).toMatchObject({ code: 'use_rtt_nonce', rtt: { max_rtt_ms: 80, samples_left: 1 } });
  t += 30;
  const done = await authorize({ rtt_nonce: first.body.rtt_nonce });
  expect(done.id_token.dba_net).toEqual({ addr_ok: true, rtt_ms: 30 });
});

it('refuses a slow sign-in after its samples, and a nonce from another address or key', async () => {
  expect((await rule({ latency: { max_rtt_ms: 50, samples: 2 } })).status).toBe(200);
  const first = await authorize();
  expect(first.body.rtt.samples_left).toBe(2);
  t += 90;
  // A helper near the server cannot answer for the page: the nonce is bound to its address and key.
  expect((await sample(first.body.rtt_nonce, '198.51.100.9')).body.code).toBe('rtt_nonce_invalid');
  expect((await sample(first.body.rtt_nonce, '203.0.113.7', 'x'.repeat(22))).body.code).toBe('rtt_nonce_invalid');
  const next = await sample(first.body.rtt_nonce);
  expect(next.body).toMatchObject({ samples: 1, rtt_ms: 90 });
  expect((await sample(next.body.nonce)).body.code).toBe('rtt_samples_taken');
  t += 70;
  const slow = await authorize({ rtt_nonce: next.body.nonce });
  expect(slow.body.denied).toBe('net_not_allowed');
  expect(new URL(slow.body.redirect).searchParams.get('error')).toBe('access_denied');
  // A stale nonce is no measurement, so it asks again.
  t += 20_000;
  expect((await authorize({ rtt_nonce: next.body.nonce })).body.code).toBe('use_rtt_nonce');
});

it('times a gated sign-in once, when its request opens, and loosening latency waits for the gate', async () => {
  const { gate, as } = await phoneGate();
  expect((await put({ audiences: { 'cronly.org': [{ any: [gate], timeout_s: 120 }] } })).status).toBe(200);
  expect((await rule({ latency: { max_rtt_ms: 80 } })).status).toBe(200);
  const first = await authorize();
  t += 20;
  const pending = await authorize({ rtt_nonce: first.body.rtt_nonce });
  expect(pending.body.pending).toBe(true);
  await as('POST', `/api/v1/gate-requests/${pending.body.gate_request.id}/answer`, { gate, decision: 'allow', number: pending.body.gate_request.number });
  const done = await authorize();
  expect(done.id_token.dba_net).toEqual({ rtt_ms: 20 });
  // Lowering the limit applies at once; raising or removing it waits for the gate.
  expect((await rule({ latency: { max_rtt_ms: 60 } })).status).toBe(200);
  expect((await rule({ latency: { max_rtt_ms: 90 } })).status).toBe(202);
  expect((await put({ net: { audiences: {} } })).status).toBe(202);
});

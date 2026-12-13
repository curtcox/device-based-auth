import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, settle } from '../test-utils/env.js';
import { generateKeyPair, exportPublicJwk, decodeJws, inspectCredential } from '../packages/verify/src/index.js';
import { sha256b64u } from '../packages/verify/src/jose.js';
import { gateHelpers } from '../test-utils/gates.js';

// FK3 (todo/fragment_kit_slice_c.md; owner 2026-12-13): a webhook gate entry may wait up to a
// week, and a gate request can be bound to the protected request's method, URL and body hash,
// which the webhook is told.

let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });
const { asker, phoneGate } = gateHelpers(() => env);
const WEEK = 604800;

async function webhookGate(reply = () => 202) {
  const pair = await generateKeyPair(true);
  const seen = [];
  env.WEBHOOK_FETCH = async (url, init) => { seen.push(decodeJws(init.body).payload); const r = reply(); return typeof r === 'number' ? new Response(null, { status: r }) : Response.json(r); };
  const created = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webhook', label: 'Vault', url: 'https://vault.example.com/dba', public_jwk: await exportPublicJwk(pair.publicKey) } });
  return { gate: created.body.id, seen };
}

describe('week-long webhook waits (FK3)', () => {
  it('lets a webhook entry wait a week, issued as vocabulary 2, and denies at the deadline', async () => {
    const { gate } = await webhookGate();
    const { ask, credential } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: WEEK, on_timeout: 'deny' }] } }]);
    expect(inspectCredential(credential).payload.ver).toBe(2);
    const pending = await ask();
    expect(pending.code).toBe('gate_pending');
    expect(pending.gate_request.deadline - Math.ceil(t / 1000)).toBe(WEEK);
    await settle(env);
    t += (WEEK - 60) * 1000;
    expect((await ask()).code).toBe('gate_pending');
    t += 61000;
    expect((await ask()).code).toBe('gate_denied');
  });

  it('refuses a wait over a day for any entry that is not all webhook gates', async () => {
    const { gate } = await webhookGate();
    const phone = await phoneGate();
    for (const any of [[phone.gate], [gate, phone.gate], ['owner']]) {
      const device = await newDevice();
      const res = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any, timeout_s: 86401 }] } }] } });
      expect(res.body.code, JSON.stringify(any)).toBe('gate_timeout_too_long');
    }
    const device = await newDevice();
    const over = await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: WEEK + 1 }] } }] } });
    expect(over.body.code).toBe('invalid_grants');
  });

  it('keeps sign-in gates to a day', async () => {
    const { gate } = await webhookGate();
    const res = await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { default: [{ any: [gate], timeout_s: 86401 }] } });
    expect(res.body.code).toBe('invalid_gates');
  });
});

describe('gate requests bound to the protected request (FK3)', () => {
  it('tells the webhook the method, URL and body hash, and approves only that request', async () => {
    const { gate, seen } = await webhookGate(() => ({ decision: 'allow' }));
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: WEEK }] } }]);
    const bodyA = await sha256b64u('{"secret":"A"}');
    const bodyB = await sha256b64u('{"secret":"B"}');
    const pending = await ask('hashbin:content:delete', undefined, bodyA);
    expect(pending.code).toBe('gate_pending');
    await settle(env);
    expect(seen[0]).toMatchObject({ type: 'gate.request', request: pending.gate_request.id, http: { method: 'POST', url: 'https://hashbin.org/api/content', body_sha256: bodyA } });
    const visible = await call(env, 'GET', `/api/v1/gate-requests/${pending.gate_request.id}`, { auth: 'alice' });
    expect(visible.body.http).toEqual({ method: 'POST', url: 'https://hashbin.org/api/content', body_sha256: bodyA });
    // Another body is another request: the approval for A does not let B through.
    expect((await ask('hashbin:content:delete', undefined, bodyB)).code).toBe('gate_pending');
    expect((await ask('hashbin:content:delete', undefined, bodyA)).allow).toBe(true);
  });

  it('refuses a malformed body hash', async () => {
    const { ask } = await asker([{ actions: ['hashbin:content:delete'] }]);
    expect((await ask('hashbin:content:delete', undefined, 'not-a-hash')).code).toBe('invalid_request');
  });
});

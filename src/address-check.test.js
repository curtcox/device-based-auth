import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, meter, setFunds } from '../test-utils/env.js';
import { generateKeyPair, exportPublicJwk, signJws, decodeJws, verifyJws, createProof } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { ADDRESS_CHECK_TYP, ADDRESS_ANSWER_TYP } from './services/address-check.js';

// Task B10 N6 (todo/network_constraints.md §5): a webhook gate with purpose "address" decides
// whether an address may act, during online decisions only, failing closed.

let env; const realNow = Date.now; let t;
let pair; let replies; let seen;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  pair = await generateKeyPair(); replies = []; seen = [];
  env.WEBHOOK_FETCH = async (url, init) => {
    const { header, payload } = decodeJws(init.body);
    seen.push({ url, header, payload, jws: init.body });
    const reply = replies.length ? replies.shift() : { allow: true, cache_s: 60 };
    if (reply === 'down') throw new TypeError('connection refused');
    if (typeof reply === 'number') return new Response(null, { status: reply });
    if (typeof reply === 'string') return new Response(reply);
    const { key = pair.privateKey, typ = ADDRESS_ANSWER_TYP, jti = payload.jti, ...claims } = reply;
    return new Response(await signJws({ typ }, { jti, ...claims }, key), { headers: { 'Content-Type': 'application/jwt' } });
  };
});
afterEach(() => { Date.now = realNow; });

const balance = async who => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;
const url = 'https://hashbin.org/api/content';

async function setup({ purpose = 'address' } = {}) {
  const gate = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webhook', label: 'Address service', url: 'https://addresses.example.com/dba', public_jwk: await exportPublicJwk(pair.publicKey), ...(purpose ? { purpose } : {}) } })).body;
  const device = await newDevice();
  const grants = [{ actions: ['hashbin:content:write'], net: { client: { addresses: { cidrs: ['198.51.100.0/24'], webhook: gate.id } } } }];
  const issued = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants } })).body;
  expect(issued.credential, JSON.stringify(issued)).toBeTruthy();
  const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
  const ask = async (ip, action = 'hashbin:content:write') => (await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential: issued.credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential: issued.credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action, context: { network: { ip } } } })).body;
  return { gate, ask, issued };
}

describe('webhook address check (B10 N6)', () => {
  it('registers address webhooks with their purpose', async () => {
    const { gate } = await setup();
    expect(gate).toMatchObject({ kind: 'webhook', purpose: 'address' });
    const listed = (await call(env, 'GET', '/api/v1/gates', { auth: 'alice' })).body.items.find(g => g.id === gate.id);
    expect(listed.purpose).toBe('address');
    const bad = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webhook', label: 'x', url: 'https://a.example.com/x', public_jwk: await exportPublicJwk(pair.publicKey), purpose: 'other' } });
    expect(bad.body.code).toBe('invalid_gate');
  });

  it('asks only when the other sources do not allow the address, signs the check, and caches the answer', async () => {
    const { ask, issued } = await setup();
    expect((await ask('198.51.100.7')).allow).toBe(true);
    expect(seen).toHaveLength(0);

    const before = await balance('alice');
    expect((await ask('203.0.113.9')).allow).toBe(true);
    expect(seen).toHaveLength(1);
    const { header, payload, jws } = seen[0];
    expect(header.typ).toBe(ADDRESS_CHECK_TYP);
    expect(payload).toMatchObject({ type: 'address.check', addr: '203.0.113.9', of: 'peer', aud: 'https://addresses.example.com/dba', audience: 'hashbin.org', action: 'hashbin:content:write', account: 'alice', cid: decodeJws(issued.credential).payload.cid });
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    expect(await verifyJws(jws, jwks.keys.find(k => k.kid === header.kid))).toBeTruthy();
    // The webhook's owner pays for the question; the cached answer is free.
    expect(before - await balance('alice')).toBe(price('address_check'));
    expect((await ask('203.0.113.9')).allow).toBe(true);
    expect(seen).toHaveLength(1);
    t += 61_000;
    replies.push({ allow: false, cache_s: 0 });
    const denied = await ask('203.0.113.9');
    expect(denied.allow).toBe(false);
    expect(denied.per_grant_reasons[0]).toContain('address_not_allowed');
    expect(seen).toHaveLength(2);
  });

  it('fails closed: down, slow, an error status, a bad or foreign signature, another jti, a malformed answer', async () => {
    const { ask } = await setup();
    const other = await generateKeyPair();
    const failures = ['down', 500, 'not a jws', { allow: true, key: other.privateKey }, { allow: true, jti: 'adc_other' }, { allow: true, typ: 'dba-gate-answer+jwt' }, { allow: 'yes' }];
    for (const [i, reply] of failures.entries()) {
      replies.push(reply);
      expect((await ask(`192.0.2.${i + 1}`)).allow, JSON.stringify(reply)).toBe(false);
    }
    expect(seen).toHaveLength(failures.length);
  });

  it('never asks an approval webhook, nor for an action the grant does not cover, nor without an address', async () => {
    const { ask } = await setup({ purpose: null });
    expect((await ask('203.0.113.9')).allow).toBe(false);
    const { ask: ask2 } = await setup();
    expect((await ask2('203.0.113.9', 'hashbin:content:delete')).allow).toBe(false);
    expect((await ask2('not-an-ip')).allow).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it('allows nothing when the webhook owner cannot pay, and asks nothing', async () => {
    const { ask } = await setup();
    await setFunds(env, 'alice', 0);
    expect((await ask('203.0.113.9')).allow).toBe(false);
    expect(seen).toHaveLength(0);
  });

  it('costs what address_check counts', async () => {
    const { ask } = await setup();
    await ask('198.51.100.7'); await ask('203.0.113.1');
    const m = meter(env);
    m.reset(); await ask('198.51.100.8'); const plain = m.read();
    m.reset(); await ask('203.0.113.2'); const asked = m.read();
    expect(asked.doRequests - plain.doRequests, asked.ops?.join(' ')).toBeLessThanOrEqual(OPERATIONS.address_check.doRequests);
    expect(asked.rowWrites - plain.rowWrites).toBeLessThanOrEqual(OPERATIONS.address_check.rowWrites);
  });
});

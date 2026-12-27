// Signed evidence in a webhook gate's answer (^mp-gate-evidence, spec/events.md §6): carried to the site as it came, or the whole answer refused.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { decodeJws, exportPublicJwk, generateKeyPair, signJws, sha256b64u, verifyGateEvidence } from '../packages/verify/src/index.js';

let env, t, key, publicJwk, gate, seen, reply;
const realNow = Date.now;
const { asker } = gateHelpers(() => env);
const now = () => Math.floor(t / 1000);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv(); seen = []; reply = () => null;
  for (const auth of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1_000_000 } });
  key = await generateKeyPair(true); publicJwk = await exportPublicJwk(key.publicKey);
  env.WEBHOOK_FETCH = async (_url, init) => {
    const { payload } = decodeJws(init.body); seen.push(payload);
    const answer = await reply(payload);
    return answer ? Response.json(answer) : new Response(null, { status: 202 });
  };
  gate = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webhook', label: 'Witness', url: 'https://witness.example.com/dba', public_jwk: publicJwk } })).body.id;
});
afterEach(() => { Date.now = realNow; });

const evidence = (req, claims = {}, { typ = 'dba-gate-evidence+jwt', signer = key.privateKey } = {}) =>
  signJws({ typ }, { kind: 'place', sub: 'dk_phone', method: 'sound', iat: now(), exp: now() + 600, strength: 'medium', req, ...claims }, signer);
async function asked() {
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate] }] } }]);
  const { gate_request } = await ask(); await settle(env);
  /** The service's late answer, with `list` as its evidence. */
  const later = async (list, decision = 'allow') => {
    const p = seen.at(-1);
    const jws = await signJws({ typ: 'dba-gate-answer+jwt' }, { gate, request: p.request, entry: p.entry, decision, iat: now(), evidence: list }, key.privateKey);
    return call(env, 'POST', new URL(p.callback).pathname, { body: jws, headers: { 'Content-Type': 'application/jwt' } });
  };
  return { ask, later, id: gate_request.id };
}
const audited = async () => (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.find(e => e.type === 'gate.approved' || e.type === 'gate.refused');

it('reaches the site unchanged, while the audit log keeps only its digest', async () => {
  const { ask, later, id } = await asked();
  const list = [await evidence(id), await evidence(id, { kind: 'presence', method: 'ultrasound', strength: 'high' })];
  expect((await later(list)).body.status).toBe('allowed');
  const [passed] = (await ask()).gates;
  expect(passed).toMatchObject({ kind: 'webhook', gate, evidence: list });
  expect((await verifyGateEvidence(passed.evidence[0], { publicJwk, request: id, now: now() })).payload).toMatchObject({ kind: 'place', sub: 'dk_phone', strength: 'medium', req: id });
  const entry = await audited();
  expect(JSON.stringify(entry)).toContain(await sha256b64u(list[0]));
  expect(JSON.stringify(entry)).not.toContain(list[0]);
});

it('may come with an answer given at once', async () => {
  reply = async p => ({ decision: 'allow', evidence: [await evidence(p.request)] });
  const { ask } = await asked();
  expect((await ask()).gates[0].evidence).toHaveLength(1);
});

it('has room for two of the longest', async () => {
  const { ask, later, id } = await asked();
  const long = { kind: 'k'.repeat(64), method: 'm'.repeat(64), sub: 's'.repeat(128) };
  expect((await later([await evidence(id, long), await evidence(id, long)])).status).toBe(200);
  expect((await ask()).allow).toBe(true);
});

it.each([
  ['about another request', () => evidence('gtr_other'), 'another gate request'],
  ['signed by another key', async id => evidence(id, {}, { signer: (await generateKeyPair(true)).privateKey }), 'not signed'],
  ['of another type', id => evidence(id, {}, { typ: 'jwt' }), 'typ'],
  ['with a claim that has no place here', id => evidence(id, { lat: 38.6 }), 'may hold only'],
  ['without a strength it knows', id => evidence(id, { strength: 'certain' }), 'strength'],
  ['that has expired', id => evidence(id, { iat: now() - 900, exp: now() - 300 }), 'expired'],
  ['from the future', id => evidence(id, { iat: now() + 300 }), 'future'],
  ['that is not a JWS', () => 'heard it', 'compact JWS'],
  ['longer than 4 KiB', id => evidence(id, { sub: 'x'.repeat(4096) }), '4096']
])('refuses the whole answer for evidence %s', async (_what, make, message) => {
  const { ask, later, id } = await asked();
  const refused = await later([await evidence(id), await make(id)]);
  expect(refused).toMatchObject({ status: 400, body: { code: 'invalid_evidence' } });
  expect(refused.body.error).toContain('evidence[1]'); expect(refused.body.error).toContain(message);
  expect((await ask()).code).toBe('gate_pending');
  expect((await later([await evidence(id)])).body.status).toBe('allowed');
});

it.each([['none', []], ['three', ['a', 'b', 'c']], ['something else', 'place']])('refuses %s in the list', async (_what, list) => {
  const { later } = await asked();
  expect((await later(list)).body).toMatchObject({ code: 'invalid_evidence', error: expect.stringContaining('1–2') });
});

it('leaves the request waiting where an answer at once has bad evidence, and the gate test says what is wrong', async () => {
  reply = async p => ({ decision: 'allow', evidence: [await evidence(p.type === 'gate.test' ? 'other' : 'gtr_other')] });
  const { ask, later, id } = await asked();
  expect((await ask()).code).toBe('gate_pending');
  expect((await later([await evidence(id)])).body.status).toBe('allowed');
  const test = () => call(env, 'POST', `/api/v1/gates/${gate}/test`, { auth: 'alice' });
  expect((await test()).body).toMatchObject({ decision: 'allow', evidence_error: 'evidence[0]: Evidence is about another gate request' });
  reply = async p => ({ decision: 'allow', evidence: [await evidence(p.jti)] });
  expect((await test()).body.evidence_error).toBeUndefined();
});

// More proof that a site asks for on one request (^mp-extra-gates, spec/credential.md §8).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, setFunds, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { createProof, createVerifier } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';

let env, t;
const realNow = Date.now;
const DELETE = 'hashbin:content:delete';
const { asker, phoneGate, balance } = gateHelpers(() => env);
const { create, join, activate, vote } = circleHelpers(() => env);
beforeEach(async () => {
  t = 1_800_000_000_000; Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

const plain = [{ actions: [DELETE] }];
const byOwner = [{ actions: [DELETE], require: { gates: [{ any: ['owner'], timeout_s: 60 }] } }];
const DEVICE = { kinds: ['dba-device'] };
const answer = (id, decision = 'allow') => call(env, 'POST', `/api/v1/gate-requests/${id}/answer`, { auth: 'alice', body: { gate: 'owner', decision } });
async function site(grants) {
  const { ask } = await asker(grants);
  return (extra, body) => ask(DELETE, undefined, body, extra);
}
/** A circle of Bob and Carol, both needed. */
async function pair() {
  const { id } = (await create({ n: 2, min_wait_s: 0 })).body;
  for (const who of ['bob', 'carol']) await join(id, who, 'person');
  await activate(id);
  return id;
}

describe('asking for more', () => {
  it('asks a gate of the account that meets it, for a grant without any, and says so in the decision', async () => {
    const { gate, as } = await phoneGate(); const ask = await site(plain);
    const pending = await ask([DEVICE]);
    expect(pending).toMatchObject({ allow: false, code: 'gate_pending', extra_gates: [DEVICE], gate_request: { id: expect.stringMatching(/^gtr_/) } });
    expect(pending.gate_requests).toEqual([pending.gate_request]);
    const seen = (await as('GET', '/api/v1/gate-requests')).body.items[0];
    expect(seen).toMatchObject({ id: pending.gate_request.id, extra: true, audience: 'hashbin.org' });
    expect((await as('POST', `/api/v1/gate-requests/${seen.id}/answer`, { gate, decision: 'allow' })).status).toBe(200);
    const allowed = await ask([DEVICE]);
    expect(allowed).toMatchObject({ allow: true, extra_gates: [DEVICE], expires_in: 0, gates: [{ kind: 'dba-device', gate, by: 'answer', requirement: { extra: 0 } }] });
    // Spent: the same question asks again.
    expect((await ask([DEVICE])).code).toBe('gate_pending');
  });

  it('adds nothing for what the grant already asks, unless that approval may be reused', async () => {
    const ask = await site(byOwner);
    const pending = await ask([{ kinds: ['owner'] }]);
    expect(pending.gate_requests).toBeUndefined();
    await answer(pending.gate_request.id);
    expect((await ask([{ kinds: ['owner'] }])).gates).toMatchObject([{ kind: 'owner', requirement: { extra: 0 } }]);
    const reusing = await site([{ actions: [DELETE], require: { gates: byOwner[0].require.gates, gates_reuse_s: 600 } }]);
    await answer((await reusing()).gate_request.id);
    expect((await reusing()).allow).toBe(true);
    expect((await reusing([{ kinds: ['owner'] }])).code).toBe('gate_pending');
  });

  it('refuses, and asks nobody, where the account has no such gate', async () => {
    const ask = await site(byOwner); const before = await balance('operator'); const mine = await balance('alice');
    const refused = await ask([{ kinds: ['owner'] }, { kinds: ['circle'], approvals: 2 }]);
    expect(refused).toMatchObject({ allow: false, code: 'extra_gate_missing', missing: [1], reasons: ['extra_gate_missing'] });
    expect(refused.gate_request).toBeUndefined();
    expect(before - await balance('operator')).toBe(price('decision')); expect(await balance('alice')).toBe(mine);
    expect((await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items).toEqual([]);
  });

  it('never asks the device whose request it is', async () => {
    const { ask, deviceId: device_id } = await asker(plain);
    expect((await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'dba-device', label: 'Itself', device_id } })).status).toBe(200);
    expect((await ask(DELETE, undefined, undefined, [DEVICE])).missing).toEqual([0]);
    const { gate } = await phoneGate();
    const { gate_request } = await ask(DELETE, undefined, undefined, [DEVICE]);
    expect((await call(env, 'GET', `/api/v1/gate-requests/${gate_request.id}`, { auth: 'alice' })).body.entries[0].any).toEqual([gate]);
  });

  it('holds a gate to the whole requirement', async () => {
    await pair(); const ask = await site(plain);
    expect((await ask([{ kinds: ['circle'], approvals: 3 }])).missing).toEqual([0]);
    expect((await ask([{ kinds: ['circle'], people: 1 }])).missing).toEqual([0]);
    const pending = await ask([{ kinds: ['circle'], approvals: 2, others_only: true }]); await settle(env);
    expect(pending.code).toBe('gate_pending');
    await vote('bob'); await vote('carol');
    expect((await ask([{ kinds: ['circle'], approvals: 2, others_only: true }])).gates).toMatchObject([{ kind: 'circle', rule: { approvals: 2 }, requirement: { extra: 0 } }]);
  });
});

describe('beside what is already under way', () => {
  it('leaves the grant\'s own request, its deadline and its approval alone, and spends both only together', async () => {
    const { gate, as } = await phoneGate(); const ask = await site(byOwner);
    const first = (await ask()).gate_request;
    t += 20_000;
    const both = await ask([DEVICE]);
    expect(both.gate_request).toEqual(first);
    expect(both.gate_requests).toHaveLength(2);
    const extra = both.gate_requests[1];
    expect(extra.deadline).toBeGreaterThan(first.deadline);
    await answer(first.id);
    const waiting = await ask([DEVICE]);
    expect(waiting).toMatchObject({ code: 'gate_pending', gate_request: { id: extra.id } });
    // An approval lasts 5 minutes; this one waits for the other for as long as that may take.
    for (let i = 0; i < 4; i += 1) { t += 70_000; await ask([DEVICE]); }
    await as('POST', `/api/v1/gate-requests/${extra.id}/answer`, { gate, decision: 'allow' });
    t += 100_000;
    const allowed = await ask([DEVICE]);
    expect(allowed.gates.map(g => [g.kind, g.requirement])).toEqual([['owner', undefined], ['dba-device', { extra: 0 }]]);
    expect((await ask()).gate_request.id).not.toBe(first.id);
  });

  it('stands for that request when the site asks again without it', async () => {
    const { gate, as } = await phoneGate(); const ask = await site(plain);
    const { id } = (await ask([DEVICE])).gate_request;
    expect(await ask()).toMatchObject({ allow: false, code: 'gate_pending', gate_request: { id } });
    // Another body is another request, so nothing stands for it.
    expect((await ask(undefined, 'A'.repeat(43))).allow).toBe(true);
    await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
    expect(await ask()).toMatchObject({ allow: true, gates: [{ requirement: { extra: null } }] });
    expect((await ask()).allow).toBe(true);
  });

  it('denies when either is refused, or not answered in time', async () => {
    const { gate, as } = await phoneGate(); const ask = await site(byOwner);
    const { gate_requests: [own, extra] } = await ask([DEVICE]);
    await as('POST', `/api/v1/gate-requests/${extra.id}/answer`, { gate, decision: 'deny' });
    await answer(own.id);
    expect(await ask([DEVICE])).toMatchObject({ allow: false, code: 'gate_denied', gate_request: { id: extra.id } });
    expect((await ask()).code).toBe('gate_denied');
    const later = await site(plain); await later([DEVICE]); t += 301_000;
    expect((await later([DEVICE])).code).toBe('gate_denied');
  });
});

describe('who pays', () => {
  it('charges the site for the gates and people it adds, and the account for its own', async () => {
    await pair(); await phoneGate(); const ask = await site(byOwner);
    const site0 = await balance('operator'); const own0 = await balance('alice');
    await ask([DEVICE, { kinds: ['circle'], approvals: 2 }]); await settle(env);
    expect(site0 - await balance('operator')).toBe(price('decision') + 2 * price('gate') + 2 * price('group_invite'));
    expect(own0 - await balance('alice')).toBe(price('gate'));
    await ask([DEVICE]); await settle(env);
    expect(site0 - await balance('operator')).toBe(2 * price('decision') + 2 * price('gate') + 2 * price('group_invite'));
  });

  it('refuses with 402 and asks nobody in its name where the site cannot pay, leaving the grant\'s own request', async () => {
    const { as } = await phoneGate(); const { ask } = await asker(byOwner);
    await setFunds(env, 'operator', price('decision') + 1);
    expect(await ask(DELETE, undefined, undefined, [DEVICE])).toMatchObject({ code: 'insufficient_balance' });
    expect((await as('GET', '/api/v1/gate-requests')).body.items).toEqual([]);
    expect((await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items).toHaveLength(1);
  });

  it('works where the site and the account are one', async () => {
    const { ask } = await asker(plain, 'operator'); const before = await balance('operator');
    expect((await ask(DELETE, undefined, undefined, [{ kinds: ['owner'] }])).code).toBe('gate_pending');
    expect(before - await balance('operator')).toBe(price('decision') + price('gate'));
  });

  it('stops at the hourly limit for the device and gate, opening nothing', async () => {
    await phoneGate(); const ask = await site(plain);
    const hash = i => String(i).padStart(43, 'A');
    for (let i = 0; i < 10; i += 1) expect((await ask([DEVICE], hash(i))).code).toBe('gate_pending');
    const before = await balance('operator');
    expect((await ask([DEVICE, { kinds: ['owner'] }], hash(10))).code).toBe('gate_rate_limited');
    expect(before - await balance('operator')).toBe(price('decision'));
    expect((await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items).toHaveLength(10);
  });
});

it.each([
  ['none', []], ['three', [DEVICE, { kinds: ['owner'] }, { kinds: ['totp'] }]], ['one kind twice', [DEVICE, DEVICE]],
  ['an unknown kind', [{ kinds: ['mother'] }]], ['an unknown member', [{ kinds: ['owner'], gate: 'gate_1' }]], ['something else', 'owner'],
  ['approvals of a gate that does not count them', [{ kinds: ['owner'], approvals: 2 }]]
])('refuses %s', async (_what, extra) => {
  const ask = await site(plain);
  expect((await ask(extra)).code).toBe('invalid_request');
});

it('is asked for with the verifier, which refuses the allow of a service that does not know it', async () => {
  const { credential, device } = await asker(plain);
  const url = 'https://hashbin.org/api/content'; const sent = [];
  const verifyWith = async answer => {
    const fetcher = async (_url, init) => { sent.push(JSON.parse(init.body)); return Response.json(answer); };
    const proof = await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential });
    const request = new Request(url, { method: 'POST', headers: { Authorization: `DBA ${credential}`, DPoP: proof } });
    return createVerifier({ audience: 'hashbin.org', fetch: fetcher, online: { apiKey: 'k' } }).verifyOnline(request, { action: DELETE, extra_gates: [DEVICE] });
  };
  expect(await verifyWith({ allow: true, extra_gates: [DEVICE] })).toMatchObject({ allow: true, status: 200 });
  expect(sent[0]).toMatchObject({ action: DELETE, audience: 'hashbin.org', extra_gates: [DEVICE] });
  expect(await verifyWith({ allow: true })).toMatchObject({ allow: false, status: 503, code: 'extra_gates_ignored' });
  expect(await verifyWith({ allow: false, code: 'extra_gate_missing', missing: [0] })).toMatchObject({ allow: false, status: 403, missing: [0] });
});

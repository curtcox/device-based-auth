import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, meter, settle } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';

// group_invite (todo/group_gate.md §7, G5) measured against its worst case in
// src/utils/cost-policy.js, as src/cost-counts.test.js does for the others.

let env; let m; const realNow = Date.now; let t;
const identity = (subject, login) => ({ provider: 'github', subject, display: { login } });
const fact = (who, body = {}) => call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: who, provider: 'github', org: '9919', member: true, ...body } });
const { asker, balance } = gateHelpers(() => env);

beforeEach(async () => {
  t = Date.UTC(2026, 0, 31, 12); Date.now = () => t;
  env = await testEnv(); m = meter(env);
  for (const who of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  for (const [who, id] of [['alice', identity('583231', 'alice-gh')], ['bob', identity('777001', 'bob-gh')]]) {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: id });
    await fact(id);
  }
});
afterEach(() => { Date.now = realNow; });

const sum = (ops, key) => ops.reduce((n, op) => n + OPERATIONS[op][key], 0);

describe('group gate costs', () => {
  it('a decision that invites one member, and that member\'s answer, fit decision + gate + group_invite', async () => {
    const gate = (await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'Acme', provider: 'github', org: '9919' } })).body.id;
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
    const before = await balance('alice');
    m.reset();
    expect((await ask()).code).toBe('gate_pending');
    await settle(env);
    const asked = m.read();
    // A decision that answers gate_pending is not charged as a decision; the gate and the invite are.
    expect(before - await balance('alice')).toBe(price('gate') + price('group_invite'));
    const [invite] = (await call(env, 'GET', '/api/v1/group-invites', { auth: 'bob' })).body.items;
    m.reset();
    expect((await call(env, 'POST', `/api/v1/group-invites/${invite.id}/answer`, { auth: 'bob', body: { decision: 'allow' } })).body.status).toBe('allowed');
    await settle(env);
    const answered = m.read();
    // Later: the decision that uses the approval deletes the request row (the gate's), compaction
    // deletes the charge's ledger rows and the audit rows (counted in each operation).
    const ops = ['decision', 'gate', 'group_invite'];
    expect(asked.doRequests + answered.doRequests, [...asked.ops, ...answered.ops].join(' ')).toBeLessThanOrEqual(sum(ops, 'doRequests'));
    expect(asked.rowWrites + answered.rowWrites).toBeLessThanOrEqual(sum(ops, 'rowWrites'));
  });

  it('sends as many invites as the balance pays for, and none when it pays for none', async () => {
    const carol = identity('777002', 'carol-gh');
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'carol', body: carol });
    await fact(carol);
    const gate = (await call(env, 'POST', '/api/v1/gates', { auth: 'carol', body: { kind: 'group', label: 'Acme', provider: 'github', org: '9919' } })).body.id;
    // carol pays for the asking device, the gate and one invite, though alice and bob could be asked.
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'carol', body: { amount_microdollars: price('issue') + price('gate') + price('group_invite') } });
    const { ask } = await asker([{ actions: ['hashbin:content:delete', 'hashbin:content:write'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }], 'carol');
    await ask(); await settle(env);
    const invited = async () => (await Promise.all(['alice', 'bob'].map(who => call(env, 'GET', '/api/v1/group-invites', { auth: who })))).flatMap(r => r.body.items);
    expect(await invited()).toHaveLength(1);
    expect(await balance('carol')).toBe(0);
    // Nothing left: the next request's gate is unpaid, and nobody else is asked.
    await ask('hashbin:content:write'); await settle(env);
    expect(await invited()).toHaveLength(1);
  });
});

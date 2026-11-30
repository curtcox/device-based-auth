import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { cleanGateInput, visibleGate } from './durable-objects/gates.js';

// todo/group_gate.md §5 (G2): the `group` gate kind. Creating one needs a live membership of the
// organisation through a linked identity and a roster for it; only invited members answer it.

let env;
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
const { audit, asker } = gateHelpers(() => env);
const ALICE = { provider: 'github', subject: '583231', display: { login: 'octocat' } };
const BOB = { provider: 'github', subject: '777001', display: { login: 'hubot' } };
const fact = (identity, body) => call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity, provider: 'github', org: '9919', member: true, ...body } });
const RELEASE = { kind: 'group', label: 'Release team', provider: 'github', org: '9919', group: '4242', n: 2 };
const create = (body, who = 'alice') => call(env, 'POST', '/api/v1/gates', { auth: who, body });

describe('group gates (G2)', () => {
  it('a member of the organisation creates one; it lists with its roster counts', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: ALICE });
    for (const who of [ALICE, BOB]) { await fact(who, {}); await fact(who, { group: '4242' }); }
    const created = await create(RELEASE);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body).toMatchObject({ kind: 'group', label: 'Release team', state: 'active', provider: 'github', org: '9919', group: '4242', n: 2, exclude_owner: true });
    const listed = (await call(env, 'GET', '/api/v1/gates', { auth: 'alice' })).body.items.find(g => g.id === created.body.id);
    expect(listed).toMatchObject({ kind: 'group', members: 2 });
    expect(JSON.stringify(listed)).not.toContain('583231');
    expect(await audit('alice')).toContain('gate.created');
    // Any member of the organisation: no group.
    expect((await create({ kind: 'group', label: 'Anyone at acme', provider: 'github', org: '9919', exclude_owner: false })).body).toMatchObject({ n: 1, exclude_owner: false });
  });

  it('needs a roster, a known group, and the creator\'s own live membership', async () => {
    expect((await create(RELEASE)).body.code).toBe('roster_unavailable');
    await fact(BOB, {}); await fact(BOB, { group: '4242' });
    expect((await create({ ...RELEASE, group: '5555' })).body.code).toBe('unknown_group');
    // Alice is not linked at all, then linked but not a member.
    expect((await create(RELEASE)).body.code).toBe('not_a_member');
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: ALICE });
    expect((await create(RELEASE)).body.code).toBe('not_a_member');
    // Bob's identity is a member, through bob's account only.
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'bob', body: BOB });
    expect((await create(RELEASE, 'bob')).status).toBe(200);
    // Leaving the organisation ends the right to create more.
    await fact(BOB, { member: false });
    expect((await create(RELEASE, 'bob')).body.code).toBe('not_a_member');
  });

  it('validates the target', () => {
    const local = { ENVIRONMENT: 'local' };
    const code = (body, e = local) => { try { cleanGateInput({ kind: 'group', label: 'x', provider: 'github', org: '9919', ...body }, e); return null; } catch (error) { return [error.code, error.message]; } };
    expect(code({})).toBeNull();
    expect(code({ provider: 'claude_org', org: 'org_1' })[0]).toBe('invalid_gate');
    expect(code({ org: 'acme' })).toEqual(['invalid_gate', expect.stringMatching(/^org must be/)]);
    expect(code({ group: 'release' })).toEqual(['invalid_gate', expect.stringMatching(/^group must be/)]);
    for (const n of [0, 6, 1.5, '2']) expect(code({ n })[0]).toBe('invalid_gate');
    expect(code({ exclude_owner: 'yes' })[0]).toBe('invalid_gate');
    expect(code({ provider: 'entra', org: '11111111-2222-3333-4444-555555555555', group: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee' })).toBeNull();
    // Off in production until the owner turns the group_gates flag on (the group_invite price approved).
    expect(code({}, { ENVIRONMENT: 'production' })[0]).toBe('gate_kind_not_available');
    expect(code({}, { ENVIRONMENT: 'production', PROVIDER_FLAGS: '{"group_gates":true}' })).toBeNull();
    expect(visibleGate({ id: 'gate_x', kind: 'group', label: 'x', provider: 'github', org: '9919', n: 1, exclude_owner: true, created_at: 1 })).not.toHaveProperty('group');
  });

  it('a grant may name one, and its owner cannot answer it as owner', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: ALICE });
    await fact(ALICE, {});
    const gate = (await create({ kind: 'group', label: 'Acme', provider: 'github', org: '9919' })).body.id;
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 120 }] } }]);
    const first = await ask();
    expect(first).toMatchObject({ allow: false, code: 'gate_pending' });
    const answered = await call(env, 'POST', `/api/v1/gate-requests/${first.gate_request.id}/answer`, { auth: 'alice', body: { gate, decision: 'allow' } });
    expect(answered).toMatchObject({ status: 403, body: { code: 'not_the_gate' } });
  });
});

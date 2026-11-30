import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, settle } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';

// todo/group_gate.md §4.3–§4.4 (G4): members answer group gate invites from their own accounts;
// n distinct approvals allow, any deny refuses, and audiences learn who approved by vendor id.

let env;
const PEOPLE = { alice: '583231', bob: '777001', carol: '777002', dave: '777003' };
const identity = who => ({ provider: 'github', subject: PEOPLE[who], display: { login: `${who}-gh` } });
const fact = (who, body = {}) => call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: identity(who), provider: 'github', org: '9919', member: true, ...body } });
const invites = who => call(env, 'GET', '/api/v1/group-invites', { auth: who }).then(r => r.body.items);
const answer = async (who, decision = 'allow', invite) => {
  const id = invite ?? (await invites(who))[0]?.id;
  const result = await call(env, 'POST', `/api/v1/group-invites/${id}/answer`, { auth: who, body: { decision } });
  await settle(env);
  return result;
};
const { asker, audit, phoneGate } = gateHelpers(() => env);

beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  for (const who of Object.keys(PEOPLE)) {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: identity(who) });
    await fact(who); await fact(who, { group: '4242' });
  }
});

async function teamGate(body = {}) {
  const created = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'Release team', provider: 'github', org: '9919', group: '4242', n: 2, ...body } });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [created.body.id], timeout_s: 300 }] } }]);
  return { gate: created.body.id, ask: async () => { const r = await ask(); await settle(env); return r; } };
}
const request = async () => (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0];

describe('group gate answers (G4)', () => {
  it('two distinct members allow; the decision names them by vendor id', async () => {
    const { ask } = await teamGate();
    expect((await ask()).code).toBe('gate_pending');
    expect((await answer('bob')).body).toMatchObject({ decision: 'allow', status: 'pending' });
    expect((await invites('bob'))[0].answered).toMatchObject({ decision: 'allow' });
    // One person cannot count twice.
    expect((await answer('bob')).body.code).toBe('already_answered');
    expect((await request()).entries[0].gates[0].approvals).toEqual([expect.objectContaining({ provider: 'github', subject: PEOPLE.bob, display: { login: 'bob-gh' } })]);
    expect((await answer('carol')).body.status).toBe('allowed');
    const decision = await ask();
    expect(decision).toMatchObject({ allow: true, gates: [{ kind: 'group', by: 'answer', approvers: [{ provider: 'github', subject: PEOPLE.bob }, { provider: 'github', subject: PEOPLE.carol }] }] });
    // Settled: everyone's invite goes, so dave cannot answer.
    for (const who of ['bob', 'carol', 'dave']) expect(await invites(who)).toEqual([]);
    expect(await audit('alice')).toEqual(expect.arrayContaining(['gate.approved']));
    expect(await audit('bob')).toContain('group_invite.approved');
  });

  it('any one member denies (a veto)', async () => {
    const { ask } = await teamGate();
    await ask();
    await answer('bob');
    expect((await answer('carol', 'deny')).body.status).toBe('denied');
    expect(await ask()).toMatchObject({ allow: false });
    expect((await request()).entries[0].answer).toMatchObject({ decision: 'deny', member: { provider: 'github', subject: PEOPLE.carol } });
  });

  it('someone who left the group or unlinked since being asked cannot answer', async () => {
    const { ask } = await teamGate();
    await ask();
    const [bobInvite] = await invites('bob');
    await fact('bob', { group: '4242', member: false });
    expect((await answer('bob', 'allow', bobInvite.id)).body.code).toBe('not_a_member');
    const [carolInvite] = await invites('carol');
    await call(env, 'DELETE', `/api/v1/identities/${(await call(env, 'GET', '/api/v1/identities', { auth: 'carol' })).body.items[0].id}`, { auth: 'carol' });
    expect((await answer('carol', 'allow', carolInvite.id)).body.code).toBe('identity_not_linked');
    expect((await request()).status).toBe('pending');
  });

  it('only invitees answer, and the owner never through another route', async () => {
    const { gate, ask } = await teamGate();
    const first = await ask();
    expect((await call(env, 'POST', `/api/v1/gate-requests/${first.gate_request.id}/answer`, { auth: 'alice', body: { gate, decision: 'allow' } })).body.code).toBe('not_the_gate');
    expect((await call(env, 'POST', '/api/v1/group-invites/ginv_nosuchinvite00/answer', { auth: 'bob', body: { decision: 'allow' } })).status).toBe(404);
    expect((await call(env, 'POST', `/api/v1/group-invites/${(await invites('bob'))[0].id}/answer`, { auth: 'bob', body: { decision: 'maybe' } })).body.code).toBe('invalid_answer');
  });

  it('a device holding dba:approvals:answer lists and answers invites; an API key cannot', async () => {
    const { as } = await phoneGate('bob', 'Bob phone');
    const { ask } = await teamGate({ n: 1 });
    await ask();
    const listed = await as('GET', '/api/v1/group-invites');
    expect(listed.body.items).toHaveLength(1);
    expect((await as('POST', `/api/v1/group-invites/${listed.body.items[0].id}/mute`)).status).toBe(403);
    expect((await as('POST', `/api/v1/group-invites/${listed.body.items[0].id}/answer`, { decision: 'allow' })).body.status).toBe('allowed');
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'carol', body: { name: 'k', scopes: ['approvals:answer'] } }));
    if (key.status === 200) expect((await call(env, 'GET', '/api/v1/group-invites', { auth: `ApiKey ${key.body.secret}` })).status).toBe(403);
  });

  it('with exclude_owner false the owner is invited and counts as one', async () => {
    const { ask } = await teamGate({ exclude_owner: false });
    await ask();
    expect(await invites('alice')).toHaveLength(1);
    await answer('alice');
    expect((await answer('dave')).body.status).toBe('allowed');
  });
});

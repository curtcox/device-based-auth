// People and software agents in a circle, and how many approvals must come from people (^mp-agent-members, spec/circles.md "People and agents").
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { DAY } from './utils/time.js';

let env, t;
const realNow = Date.now;
const { asker } = gateHelpers(() => env);
const { create, invite, accept, join, activate, circle, propose, inbox, vote } = circleHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

/** A circle that is on, of `members`: { account: 'person' | 'agent' | null (from before anyone said) }. */
async function mixed(members, settings = {}) {
  const { id } = (await create({ min_wait_s: 0, ...settings })).body;
  for (const [account, as] of Object.entries(members)) await join(id, account, as ?? undefined);
  await activate(id);
  return id;
}
async function asked(gate) {
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 300 }] } }]);
  expect((await ask()).code).toBe('gate_pending'); await settle(env);
  return ask;
}
const member = async (id, account) => (await circle(id)).members.find(m => m.account === account);
const say = (auth, path, as) => call(env, 'PUT', path, { auth, body: { as } });
const ownerSays = (id, account, as) => say('alice', `/api/v1/circles/${id}/members/${account}/kind`, as);
const memberSays = (id, account, as) => say(account, `/api/v1/circle-memberships/alice/${id}/kind`, as);

describe('what a member is', () => {
  it('is what the invitation says and the member accepts, exactly', async () => {
    const { id } = (await create()).body;
    const made = await invite(id, 'bob', 'agent');
    expect(made.as).toBe('agent');
    expect((await call(env, 'POST', '/api/v1/circle-invitations/inspect', { auth: 'bob', body: { token: made.token } })).body.as).toBe('agent');
    for (const as of [undefined, 'person']) expect((await accept(made.token, 'bob', as)).body.code).toBe('member_kind_mismatch');
    expect((await call(env, 'GET', '/api/v1/circle-memberships', { auth: 'bob' })).body.items).toEqual([]);
    expect((await accept(made.token, 'bob', 'agent')).status).toBe(200);
    expect(await member(id, 'bob')).toMatchObject({ as: 'agent', stated: { owner: 'agent', member: 'agent' } });
    expect((await call(env, 'GET', '/api/v1/circle-memberships', { auth: 'bob' })).body.items[0].as).toBe('agent');
    expect((await call(env, 'POST', `/api/v1/circles/${id}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': 'x' }, body: { account: 'carol', label: 'C', as: 'robot' } })).body.code).toBe('invalid_member');
  });

  it('is unstated from before anyone was asked, and a person once both say so', async () => {
    const id = await mixed({ bob: null, carol: 'person' });
    expect(await member(id, 'bob')).toMatchObject({ as: 'unstated', stated: {} });
    expect((await ownerSays(id, 'bob', 'person')).body.as).toBe('unstated');
    expect((await memberSays(id, 'bob', 'person')).body.as).toBe('person');
  });

  it('becomes an agent when either side says so, and a person again only by a new invitation', async () => {
    const id = await mixed({ bob: 'person', carol: 'person', dave: 'person' });
    expect((await memberSays(id, 'bob', 'agent')).body.as).toBe('agent');
    expect((await ownerSays(id, 'bob', 'person')).body.code).toBe('circle_invitation_needed');
    expect((await memberSays(id, 'bob', 'person')).body.code).toBe('circle_invitation_needed');
    expect((await ownerSays(id, 'carol', 'agent')).body.as).toBe('agent');
    expect((await memberSays(id, 'eve', 'agent')).status).toBe(404);
    await propose(id, { remove_members: ['bob'] }); await settle(env); t += DAY + 1;
    expect(await member(id, 'bob')).toBeUndefined(); await settle(env);
    await accept((await invite(id, 'bob', 'person', 'again')).token, 'bob', 'person');
    expect(await member(id, 'bob')).toMatchObject({ as: 'person', approval_announced: false });
    expect((await call(env, 'GET', '/api/v1/circle-memberships', { auth: 'bob' })).body.items[0].as).toBe('person');
  });
});

describe('min_people', () => {
  it('needs that many approvals from people, however many agents approve', async () => {
    const ask = await asked(await mixed({ bob: 'agent', carol: 'agent', dave: 'person' }, { min_people: 1 }));
    expect((await inbox('bob'))[0]).toMatchObject({ n: 2, min_people: 1 });
    expect([await vote('bob'), await vote('carol'), await vote('dave')]).toEqual(['pending', 'pending', 'allowed']);
    expect((await ask()).allow).toBe(true);
  });

  it('does not count an unstated member, though its approval counts toward n', async () => {
    const gate = await mixed({ bob: null, carol: null, dave: 'person' }, { min_people: 1 });
    await asked(gate);
    expect([await vote('bob'), await vote('carol')]).toEqual(['pending', 'pending']);
    const request = (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0];
    expect(request.entries[0].gates[0].approvals.map(a => a.as)).toEqual(['unstated', 'unstated']);
    expect(await vote('dave')).toBe('allowed');
  });

  it('is judged as members are when it decides: one called an agent meanwhile no longer counts', async () => {
    const gate = await mixed({ bob: 'person', carol: 'agent', dave: 'person' }, { min_people: 1 });
    await asked(gate);
    await vote('bob');
    await memberSays(gate, 'bob', 'agent');
    expect(await vote('carol')).toBe('pending');
    expect(await vote('dave')).toBe('allowed');
  });

  it('refuses at once, where votes are counted, when too few people are left', async () => {
    await asked(await mixed({ bob: 'agent', carol: 'agent', dave: 'person' }, { min_people: 1, on_deny: 'vote' }));
    expect(await vote('bob')).toBe('pending');
    expect(await vote('dave', 'deny')).toBe('denied');
  });

  it('is at most n, waits a day to go down, and cannot ask for more people than there are', async () => {
    expect((await create({ n: 2, min_people: 3 })).body.code).toBe('invalid_gate');
    const draft = (await create({ min_people: 2 })).body.id;
    await join(draft, 'bob', 'person'); await join(draft, 'carol', 'agent');
    expect((await call(env, 'POST', `/api/v1/gates/${draft}/activate`, { auth: 'alice', body: {} })).body.code).toBe('circle_not_ready');
    const id = await mixed({ bob: 'person', carol: 'person', dave: 'agent' }, { min_people: 1 });
    expect((await propose(id, { min_people: 2 }, 'up')).body.status).toBe('applied'); await settle(env);
    expect((await propose(id, { remove_members: ['bob'] }, 'leave')).body.code).toBe('circle_not_ready');
    expect((await propose(id, { min_people: 0 }, 'down')).body.status).toBe('announcing');
  });

  it('counts the owner as a person where their vote counts', async () => {
    const id = await mixed({ bob: 'agent', carol: 'agent' }, { min_people: 1, owner_votes: true });
    expect((await circle(id)).min_people).toBe(1);
    // Nobody but the owner is a person here, so without that vote it cannot pass.
    await asked(id);
    expect([await vote('bob'), await vote('carol')]).toEqual(['pending', 'pending']);
  });
});

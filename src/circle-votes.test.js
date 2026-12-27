// A circle that counts votes instead of giving each member a veto (^mp-votes, spec/circles.md "Refusals").
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { DAY, MINUTE } from './utils/time.js';

let env, t;
const realNow = Date.now;
const { asker, balance } = gateHelpers(() => env);
const { create, ready, join, circle, propose, inbox, answer } = circleHelpers(() => env);
const FOUR = ['bob', 'carol', 'dave', 'erin'];
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', ...FOUR, 'frank', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

/** A circle of four that needs `n`, and a request that waits for it (`beside`: other gates of the entry). */
async function voting({ n = 3, min_wait_s = 0, members = FOUR, beside = [], ...settings } = {}) {
  const gate = await ready(members, { n, min_wait_s, on_deny: 'vote', ...settings });
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate, ...beside], timeout_s: 300 }] } }]);
  const open = async () => { expect((await ask()).code).toBe('gate_pending'); await settle(env); };
  await open();
  return { gate, ask, open };
}
const vote = async (who, decision) => answer(who, (await inbox(who))[0].id, decision);
const status = async (who, decision) => { const r = await vote(who, decision); return r.body.status ?? r.body.code; };
const request = async () => (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0];

describe('counting', () => {
  it('allows at n approvals although one refused, and says so only to the owner', async () => {
    const { ask } = await voting();
    expect((await inbox('bob'))[0]).toMatchObject({ n: 3, of: 4, on_deny: 'vote' });
    expect([await status('bob', 'deny'), await status('carol', 'allow'), await status('dave', 'allow')]).toEqual(['pending', 'pending', 'pending']);
    expect((await request()).entries[0].gates[0]).toMatchObject({ on_deny: 'vote', approvals: [{ subject: 'carol' }, { subject: 'dave' }], refusals: [{ subject: 'bob' }] });
    expect(await status('erin', 'allow')).toBe('allowed');
    const decision = await ask();
    expect(decision).toMatchObject({ allow: true, gates: [{ kind: 'circle', by: 'answer', approvers: [{ subject: 'carol' }, { subject: 'dave' }, { subject: 'erin' }] }] });
    expect(JSON.stringify(decision)).not.toContain('bob');
  });

  it.each([
    ['3 of 4: the second refusal', 3, ['allow', 'deny', 'deny'], ['pending', 'pending', 'denied']],
    ['2 of 4: the third refusal', 2, ['deny', 'deny', 'deny'], ['pending', 'pending', 'denied']],
    ['4 of 4: the first refusal', 4, ['allow', 'deny'], ['pending', 'denied']],
    ['1 of 4: only when all refuse', 1, ['deny', 'deny', 'deny', 'deny'], ['pending', 'pending', 'pending', 'denied']]
  ])('refuses as soon as n is out of reach: %s', async (_when, n, votes, expected) => {
    const { ask } = await voting({ n });
    const got = [];
    for (const [i, decision] of votes.entries()) got.push(await status(FOUR[i], decision));
    expect(got).toEqual(expected);
    expect((await ask()).code).toBe('gate_denied');
  });

  it('is refused at its deadline when the votes never come', async () => {
    const { ask } = await voting();
    await vote('bob', 'allow'); await vote('carol', 'allow');
    t += 300_000; expect((await ask()).code).toBe('gate_denied');
  });
});

describe('changing one’s mind', () => {
  it('lets an approval become a refusal while the request waits, and never the other way', async () => {
    const { ask } = await voting({ n: 2, min_wait_s: 60 });
    await vote('bob', 'allow'); await vote('carol', 'allow');
    expect(await status('bob', 'deny')).toBe('pending');
    expect(await status('bob', 'allow')).toBe('already_answered'); expect(await status('bob', 'deny')).toBe('already_answered');
    t += MINUTE; expect((await ask()).code).toBe('gate_pending'); // One approval is left.
    expect(await status('dave', 'allow')).toBe('allowed');
    expect((await ask()).gates[0].approvers.map(a => a.subject)).toEqual(['carol', 'dave']);
  });

  it('counts votes beyond n during the wait, so one change of mind does not undo it', async () => {
    const { ask } = await voting({ n: 2, min_wait_s: 60 });
    for (const who of ['bob', 'carol', 'dave']) expect(await status(who, 'allow')).toBe('pending');
    await vote('bob', 'deny');
    t += MINUTE; expect((await ask()).allow).toBe(true);
    expect(await status('erin', 'deny')).not.toBe('denied'); // Settled: too late.
  });
});

describe('who has a vote', () => {
  it('is out of reach once a voter who has not answered stops sharing, but an approval given stays', async () => {
    const { ask, gate } = await voting({ n: 3 });
    const stop = who => call(env, 'PUT', `/api/v1/circles/${gate}/members/${who}/sharing`, { auth: 'alice', body: { enabled: false } });
    await vote('bob', 'allow'); await stop('bob'); await stop('carol');
    expect((await ask()).code).toBe('gate_pending'); // bob, dave and erin are three.
    await stop('dave');
    expect((await ask()).code).toBe('gate_denied');
  });

  it('does not ask, or pay for, a member whose approval role has not started', async () => {
    const { gate, ask, open } = await voting({ n: 1, members: ['bob', 'carol'] });
    await vote('bob', 'deny'); await vote('carol', 'deny'); expect((await ask()).code).toBe('gate_denied');
    await join(gate, 'frank');
    t += 301_000; await open();
    expect(await inbox('frank')).toEqual([]); expect((await inbox('bob'))[0].of).toBe(2);
    const added = (await propose(gate, { enable_members: ['frank'] })).body; await settle(env);
    expect(added.effective_at).toBeNull(); t += DAY; await circle(gate); await open();
    expect((await inbox('frank'))[0].of).toBe(3); expect(await status('frank', 'allow')).toBe('allowed');
  });

  it('is refused at once when too few can be asked, unless another gate may still answer', async () => {
    const gate = await ready(['bob', 'carol'], { n: 2, min_wait_s: 0, on_deny: 'vote' });
    await call(env, 'PUT', `/api/v1/circle-memberships/alice/${gate}/sharing`, { auth: 'bob', body: { enabled: false } });
    const entry = (...any) => [{ actions: ['hashbin:content:delete'], require: { gates: [{ any, timeout_s: 300 }] } }];
    const alone = await asker(entry(gate)), beside = await asker(entry(gate, 'owner'));
    await alone.ask(); await settle(env); t += 1000; await beside.ask(); await settle(env);
    expect((await alone.ask()).code).toBe('gate_denied'); expect((await beside.ask()).code).toMatch(/pending/);
    // A refusal counts there too: the circle was asked, and said no.
    expect(await status('carol', 'deny')).toBe('denied');
  });
});

describe('the rule', () => {
  it('is a veto unless said otherwise, and refuses other words', async () => {
    const { id } = (await create()).body;
    expect((await circle(id)).on_deny).toBe('veto');
    expect((await create({ on_deny: 'majority' })).body.code).toBe('invalid_gate');
  });

  it('weakens from veto to vote after an announced day, and back at once', async () => {
    const gate = await ready(['bob', 'carol'], { min_wait_s: 0 });
    // A circle from before the setting has none stored.
    const storage = env.ACCOUNTS.get('alice').storage;
    const { on_deny: _none, ...before } = await storage.get(`gate:${gate}`); await storage.put(`gate:${gate}`, before);
    const looser = (await propose(gate, { on_deny: 'vote' })).body; await settle(env);
    expect(looser).toMatchObject({ status: 'announcing', change: { on_deny: 'vote', n: 2 } });
    const [notice] = (await call(env, 'GET', '/api/v1/circle-notices', { auth: 'bob' })).body.items;
    expect(notice.summary).toMatchObject({ on_deny: 'vote', weakening: true });
    expect((await circle(gate)).on_deny).toBe('veto');
    t += DAY; expect((await circle(gate)).on_deny).toBe('vote');
    await env.ACCOUNTS.get('alice').alarm(); await settle(env);
    const read = await call(env, 'GET', `/api/v1/circles/${gate}/policy`, { auth: 'alice' });
    expect(read.body.gate).toMatchObject({ on_deny: 'vote', receiving_veto_count: 0, receiving_approver_count: 2 });
    expect((await propose(gate, { on_deny: 'veto', n: 1 }, 'mixed')).body.code).toBe('mixed_change');
    expect((await propose(gate, { on_deny: 'veto' }, 'back')).body).toMatchObject({ status: 'applied' });
    expect((await circle(gate)).on_deny).toBe('veto');
  });

  it('ends what is waiting when it changes', async () => {
    const { ask, gate } = await voting({ n: 2 });
    await vote('bob', 'allow');
    await propose(gate, { on_deny: 'veto' });
    expect((await ask()).code).toBe('gate_denied');
    expect(await status('carol', 'allow')).not.toBe('allowed');
  });

  it('costs what a circle that vetoes costs', async () => {
    const spent = async on_deny => {
      const gate = await ready(['bob', 'carol'], { on_deny, label: on_deny });
      const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 120 }] } }]);
      const before = await balance('alice'); await ask(); await settle(env);
      return before - await balance('alice');
    };
    expect(await spent('vote')).toBe(await spent('veto'));
  });
});

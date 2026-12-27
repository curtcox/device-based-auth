// What an allowed online decision tells the site about the gates that passed (^mp-decision-evidence, spec/credential.md §8).
import { afterEach, beforeEach, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';

let env, t;
const realNow = Date.now;
const DELETE = 'hashbin:content:delete';
const { asker, phoneGate } = gateHelpers(() => env);
const { create, join, activate, circle, vote } = circleHelpers(() => env);
beforeEach(async () => {
  t = 1_800_000_000_000; Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

const grant = (...gates) => [{ actions: [DELETE], require: { gates } }];
/** Bob and Carol as people, Dave as an agent; votes are counted. */
async function mixed(settings) {
  const { id } = (await create({ n: 2, min_wait_s: 60, on_deny: 'vote', min_people: 1, ...settings })).body;
  for (const [who, as] of [['bob', 'person'], ['carol', 'person'], ['dave', 'agent']]) await join(id, who, as);
  await activate(id);
  return id;
}

it('names the circle, the rule it went by, what each approver is, and how many were against', async () => {
  const gate = await mixed();
  const { ask } = await asker(grant({ any: [gate], timeout_s: 300 }));
  expect((await ask()).gates).toBeUndefined(); await settle(env);
  const opened = Math.floor(t / 1000);
  t += 10_000; await vote('carol', 'deny'); await vote('dave'); await vote('bob');
  t += 60_000;
  const decision = await ask();
  expect(decision.gates).toEqual([{
    kind: 'circle', by: 'answer', gate, approvers: [{ provider: 'dba', subject: 'dave', as: 'agent' }, { provider: 'dba', subject: 'bob', as: 'person' }],
    rule: { approvals: 2, of: 3, on_deny: 'vote', people: 1, owner_votes: false, version: (await circle(gate)).policy_version, min_wait_s: 60 }, against: 1, opened_at: opened, settled_at: opened + 70
  }]);
  // Neither who voted against nor the name the owner gave the circle.
  expect(JSON.stringify(decision)).not.toMatch(/carol|My chosen people/);
});

it('says which requirement of the site\'s policy each entry met', async () => {
  const { catalog } = (await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body;
  const all = [{ kinds: ['dba-device'] }, { kinds: ['circle'], approvals: 2 }];
  expect((await call(env, 'PATCH', '/api/v1/audiences/hashbin.org', { auth: 'operator', body: { catalog: catalog.map(e => e.action === DELETE ? { ...e, gates: { all } } : e) } })).status).toBe(200);
  t += 61_000;
  const people = await mixed({ min_wait_s: 0 }); const { gate, as } = await phoneGate();
  const { ask } = await asker(grant({ any: [people] }, { any: ['owner'], timeout_s: 30, on_timeout: 'allow' }, { any: [gate], timeout_s: 600 }));
  const { gate_request: { id } } = await ask(); await settle(env);
  await vote('bob'); await vote('carol'); t += 31_000;
  await as('POST', `/api/v1/gate-requests/${id}/answer`, { gate, decision: 'allow' });
  const { gates, by_timeout } = await ask();
  expect(by_timeout).toBe(true);
  expect(gates.map(g => [g.kind, g.gate, g.by, g.requirement])).toEqual([['circle', people, 'answer', { policy: 1 }], [null, undefined, 'timeout', undefined], ['dba-device', gate, 'answer', { policy: 0 }]]);
  // Nobody answered for the owner, so no rule was met there.
  expect(gates[1]).toEqual({ kind: null, by: 'timeout', opened_at: expect.any(Number), settled_at: expect.any(Number) });
  expect(gates[2].rule).toEqual({ approvals: 1, min_wait_s: 0 });
});

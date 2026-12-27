// Several circles on one account (^mp-circles): each has its own people, clock and history, and none stands in for another.
import { afterEach, beforeEach, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { circleHelpers } from '../test-utils/circles.js';
import { DAY, MINUTE } from './utils/time.js';

let env, t;
const realNow = Date.now;
const { asker, audit } = gateHelpers(() => env);
const { create, ready, join, circle, propose, inbox, answer } = circleHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 5000000 } });
});
afterEach(() => { Date.now = realNow; });

const grants = (...any) => [{ actions: ['hashbin:content:delete'], require: { gates: [{ any, timeout_s: 300 }] } }];
const circles = async () => (await call(env, 'GET', '/api/v1/circles', { auth: 'alice' })).body.items;
const signIn = async body => call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body });
const entry = id => [{ any: [id], timeout_s: 120 }];
const row = id => env.ACCOUNTS.get('alice').storage.get(`gate:${id}`);

it('holds up to 8 circles, and one that was removed makes room', async () => {
  const on = await ready();
  for (let i = 2; i <= 8; i++) expect((await create({ label: `Circle ${i}` })).status).toBe(200);
  expect(await circles()).toHaveLength(8);
  const ninth = await create();
  expect([ninth.status, ninth.body.code]).toEqual([409, 'circle_limit']);
  await propose(on, { delete: true }); await settle(env);
  expect((await create()).body.code).toBe('circle_limit'); // Announced is not removed.
  t += DAY; expect((await circle(on)).state).toBe('deleted');
  expect((await create()).status).toBe(200);
  expect((await create()).body.code).toBe('circle_limit');
});

it('forgets a removed circle once its notices are gone, and never counts it as one of the 20 gates', async () => {
  const on = await ready();
  await propose(on, { delete: true }); await settle(env); t += DAY; await circle(on);
  for (let i = 0; i < 7; i++) expect((await create()).status).toBe(200);
  for (let i = 7; i < 20; i++) expect((await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'webauthn', label: `Key ${i}` } })).status).toBe(200);
  expect((await create()).body.code).toBe('too_many_gates');
  const [draft] = await circles();
  const replace = async () => { expect((await call(env, 'DELETE', `/api/v1/gates/${(await circles())[0].id}`, { auth: 'alice' })).status).toBe(200); expect((await create()).status).toBe(200); };
  t += 29 * DAY; await replace(); expect(await row(on)).toMatchObject({ state: 'deleted' });
  t += DAY; await replace(); expect(await row(on)).toBeUndefined();
  expect(await row(draft.id)).toBeUndefined();
});

it('announces a change to one circle to its own people, and leaves the others as they are', async () => {
  const a = await ready(['bob', 'carol']), b = await ready(['carol', 'dave'], { label: 'Recovery' });
  const first = (await propose(a, { n: 1 })).body; await settle(env);
  t += DAY / 2;
  // The same key names another change on another circle, and a second one may be announced while the first waits.
  const second = (await propose(b, { delete: true })).body; await settle(env);
  expect(second.id).not.toBe(first.id);
  const notices = async who => (await call(env, 'GET', '/api/v1/circle-notices', { auth: who })).body.items.map(n => n.gate);
  expect(await notices('bob')).toEqual([a]); expect(await notices('dave')).toEqual([b]); expect((await notices('carol')).sort()).toEqual([a, b].sort());
  t += DAY / 2; await env.ACCOUNTS.get('alice').alarm();
  expect(await circle(a)).toMatchObject({ n: 1, pending_change: null, state: 'active' });
  expect(await circle(b)).toMatchObject({ n: 2, pending_change: second.id, state: 'active' });
  expect((await call(env, 'DELETE', `/api/v1/circles/${a}/changes/${second.id}`, { auth: 'alice' })).body.code).toBe('not_found');
  t += DAY / 2; expect((await circle(b)).state).toBe('deleted');
  expect((await circle(a)).state).toBe('active');
});

it('asks only the circle a grant names, and counts the approvals of each circle apart', async () => {
  const a = await ready(['bob', 'carol']), b = await ready(['bob', 'dave'], { label: 'Recovery' });
  const { ask } = await asker(grants(a)); await ask(); await settle(env);
  expect((await inbox('bob')).map(i => i.label)).toEqual(['My chosen people']); expect(await inbox('dave')).toEqual([]);

  // Either circle may answer the next one: an approval in each is two approvals of two, not two of one.
  const either = await asker(grants(a, b)); await either.ask(); await settle(env);
  const say = async (who, label) => answer(who, (await inbox(who)).filter(i => i.label === label).at(-1).id, 'allow');
  await say('dave', 'Recovery'); await say('carol', 'My chosen people');
  t += MINUTE; expect((await either.ask()).code).toBe('gate_pending');
  await say('bob', 'Recovery');
  expect(await either.ask()).toMatchObject({ allow: true, gates: [{ kind: 'circle', approvers: [{ subject: 'dave' }, { subject: 'bob' }] }] });
});

it('needs the approval of the circle that guards sign-in before another takes its place', async () => {
  const strict = await ready(), easy = await ready(['dave'], { label: 'Easy', n: 1, min_wait_s: 0 });
  await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' });
  expect((await signIn({ default: entry(strict) })).status).toBe(200);
  const swapped = await signIn({ default: entry(easy) });
  expect(swapped.body.code).toBe('gate_pending'); await settle(env);
  expect(await inbox('dave')).toEqual([]); // The new circle has no say in it.
  expect((await inbox('bob')).map(i => i.label)).toEqual(['My chosen people']);
  // Offering it beside the first is a way around it too; asking both is stricter.
  expect((await signIn({ default: [{ any: [strict, easy], timeout_s: 120 }] })).body.code).toBe('gate_pending');
  expect((await signIn({ default: [...entry(strict), ...entry(easy)] })).status).toBe(200);
});

it('takes only the removed circle out of the sign-in settings', async () => {
  const a = await ready(), b = await ready(['dave'], { label: 'Recovery', n: 1 });
  await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' });
  expect((await signIn({ default: [...entry(a), ...entry(b)], audiences: { 'hashbin.org': [{ any: [a, b], timeout_s: 120 }] } })).status).toBe(200);
  await propose(a, { delete: true }); await settle(env); t += DAY; expect((await circle(a)).state).toBe('deleted');
  const kept = await env.ACCOUNTS.get('alice').storage.get('signin_gates');
  expect(kept.default.map(e => e.any)).toEqual([[b]]); expect(kept.audiences['hashbin.org'].map(e => e.any)).toEqual([[b]]);
});

it('drops the oldest finished changes, not one another circle still waits for', async () => {
  const quiet = await ready(['dave'], { n: 1 }), busy = await ready();
  const waiting = (await propose(quiet, { delete: true })).body; await settle(env);
  for (let i = 1; i <= 33; i++) {
    t += 1000;
    const r = await propose(busy, { min_wait_s: 60 + i }, `step-${i}`);
    expect(r.status, JSON.stringify(r.body)).toBe(200); await settle(env);
  }
  expect((await env.ACCOUNTS.get('alice').storage.list({ prefix: 'circle-change:' })).size).toBe(32);
  t = waiting.requested_at + DAY + MINUTE; await env.ACCOUNTS.get('alice').alarm();
  expect((await circle(quiet)).state).toBe('deleted');
  expect(await audit('alice')).toContain('circle.change_requested');
});

it('lets one person be in two circles and stop hearing from one of them', async () => {
  const a = await ready(['bob'], { n: 1 }), b = await ready(['bob'], { label: 'Recovery', n: 1 });
  expect((await call(env, 'GET', '/api/v1/circle-memberships', { auth: 'bob' })).body.items.map(m => m.gate).sort()).toEqual([a, b].sort());
  await call(env, 'PUT', `/api/v1/circle-memberships/alice/${a}/sharing`, { auth: 'bob', body: { enabled: false } });
  expect((await circle(a)).members[0].receiving).toBe(false); expect((await circle(b)).members[0].receiving).toBe(true);
  await join(b, 'carol');
  expect((await circle(a)).members).toHaveLength(1);
});

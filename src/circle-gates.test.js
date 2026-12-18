import { afterEach, beforeEach, expect, it } from 'vitest';
import { call, settle, testEnv, meter } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price } from './utils/pricing.js';
import { gateHelpers } from '../test-utils/gates.js';

let env, t;
const realNow = Date.now;
const { asker } = gateHelpers(() => env);
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth, body: { amount_microdollars: 1000000 } });
});
afterEach(() => { Date.now = realNow; });

async function make(n = 2) {
  const made = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'My chosen people', n, min_wait_s: 60 } });
  expect(made.status, JSON.stringify(made.body)).toBe(200); return made.body.id;
}
async function invite(gate, member) {
  const r = await call(env, 'POST', `/api/v1/circles/${gate}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': `${gate}-${member}` }, body: { account: member, label: member } });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return { ...r.body, token: decodeURIComponent(new URL(r.body.join_url).hash.slice('#circle-join/'.length)) };
}
const accept = (token, auth) => call(env, 'POST', '/api/v1/circle-invitations/accept', { auth, body: { token } });
async function activate(gate) {
  const r = await call(env, 'POST', `/api/v1/gates/${gate}/activate`, { auth: 'alice', body: {} });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
}
const inbox = async auth => (await call(env, 'GET', '/api/v1/group-invites', { auth })).body.items;
const answer = (auth, id, decision) => call(env, 'POST', `/api/v1/group-invites/${id}/answer`, { auth, body: { decision } });
async function ready() {
  const gate = await make();
  for (const person of ['bob', 'carol']) expect((await accept((await invite(gate, person)).token, person)).status).toBe(200);
  await activate(gate); return gate;
}
const grants = gate => [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 120 }] } }];

it('requires target-bound consent, sufficient members, and never persists or lists invitation tokens', async () => {
  const gate = await make();
  expect((await call(env, 'POST', `/api/v1/gates/${gate}/activate`, { auth: 'alice', body: {} })).body.code).toBe('circle_not_ready');
  expect((await call(env, 'POST', `/api/v1/circles/${gate}/invitations`, { auth: 'alice', headers: { 'Idempotency-Key': 'self' }, body: { account: 'alice', label: 'Me' } })).body.code).toBe('self_approval');
  const bob = await invite(gate, 'bob');
  expect((await invite(gate, 'bob')).join_url).toBe(bob.join_url);
  expect((await accept(bob.token, 'carol')).status).toBe(403);
  expect((await accept(bob.token, 'bob')).status).toBe(200);
  expect((await accept(bob.token, 'bob')).status).toBe(200); // Lost acceptance reply is recoverable.
  expect((await accept((await invite(gate, 'carol')).token, 'carol')).status).toBe(200);
  await activate(gate);
  const metadata = (await call(env, 'GET', `/api/v1/circles/${gate}`, { auth: 'alice' })).body;
  expect(metadata.members.map(m => m.account)).toEqual(['bob', 'carol']);
  expect(JSON.stringify(metadata)).not.toContain('token_hash');
  expect(JSON.stringify(await env.ACCOUNTS.get('alice').storage.get(`gate:${gate}`))).not.toContain(bob.token);
  expect((await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'circle', label: 'Bypass', n: 1 } })).body.code).toBe('circle_exists');
  expect((await call(env, 'DELETE', `/api/v1/gates/${gate}`, { auth: 'alice' })).body.code).toBe('circle_change_required');
});

it('enforces two distinct accounts and the circle minimum wait, excluding the owner', async () => {
  const gate = await ready(); const { ask } = await asker(grants(gate));
  const first = await ask(); await settle(env);
  const b = (await inbox('bob'))[0], c = (await inbox('carol'))[0];
  expect(b).toMatchObject({ provider: 'dba', n: 2, not_before: t + 60000 });
  expect((await call(env, 'POST', `/api/v1/gate-requests/${first.gate_request.id}/answer`, { auth: 'alice', body: { gate, decision: 'allow' } })).status).toBe(403);
  expect((await answer('bob', b.id, 'allow')).body.status).toBe('pending');
  expect((await answer('bob', b.id, 'allow')).body.code).toBe('already_answered');
  expect((await answer('carol', c.id, 'allow')).body.status).toBe('pending');
  expect((await ask()).code).toBe('gate_pending');
  t += 60000; expect(await ask()).toMatchObject({ allow: true, gates: [{ kind: 'circle', by: 'answer', approvers: [{ provider: 'dba', subject: 'bob' }, { provider: 'dba', subject: 'carol' }] }] });
});

it('allows either chosen person to veto after the quorum approved during the wait', async () => {
  const gate = await ready(); const { ask } = await asker(grants(gate)); await ask(); await settle(env);
  const b = (await inbox('bob'))[0], c = (await inbox('carol'))[0];
  await answer('bob', b.id, 'allow'); await answer('carol', c.id, 'allow');
  expect((await answer('bob', b.id, 'deny')).body.status).toBe('denied');
  t += 60000; expect((await ask()).code).toBe('gate_denied');
});

it('stops source disclosure immediately while preserving the required approval role', async () => {
  const gate = await ready(); const { ask } = await asker(grants(gate)); await ask(); await settle(env);
  const b = (await inbox('bob'))[0]; expect(b).toBeDefined();
  const off = await call(env, 'PUT', `/api/v1/circles/${gate}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  expect(off.body.sharing).toBe(false); expect(await inbox('bob')).toEqual([]);
  expect((await answer('bob', b.id, 'allow')).status).not.toBe(200);
  const circle = (await call(env, 'GET', `/api/v1/circles/${gate}`, { auth: 'alice' })).body;
  expect(circle.n).toBe(2); expect(circle.members).toHaveLength(2);
  expect(circle.members.find(m => m.account === 'bob').sharing).toBe(false);
});

it('lets a recipient stop receiving without granting power to turn the owner’s disclosure back on', async () => {
  const gate = await ready();
  const path = `/api/v1/circle-memberships/alice/${gate}/sharing`;
  expect((await call(env, 'PUT', path, { auth: 'bob', body: { enabled: false } })).body.sharing).toBe(false);
  await call(env, 'PUT', `/api/v1/circles/${gate}/members/bob/sharing`, { auth: 'alice', body: { enabled: false } });
  await call(env, 'PUT', path, { auth: 'bob', body: { enabled: true } });
  const { ask } = await asker(grants(gate)); await ask(); await settle(env);
  expect(await inbox('bob')).toEqual([]);
});

it('does not give an added member immediate approval power over an active circle', async () => {
  const gate = await ready(); expect((await accept((await invite(gate, 'dave')).token, 'dave')).status).toBe(200);
  const { ask } = await asker(grants(gate)); await ask(); await settle(env);
  const d = (await inbox('dave'))[0]; expect(d).toBeDefined();
  expect((await answer('dave', d.id, 'allow')).body.code).toBe('approval_not_active');
  expect((await answer('dave', d.id, 'deny')).body.status).toBe('denied');
});

it('revokes a pending invitation and rejects expired links', async () => {
  const gate = await make(1); const bob = await invite(gate, 'bob');
  await call(env, 'DELETE', `/api/v1/circles/${gate}/invitations/${bob.id}`, { auth: 'alice' });
  expect((await accept(bob.token, 'bob')).status).toBe(403);
  const carol = await invite(gate, 'carol'); t += 2 * 86400000 + 1;
  expect((await accept(carol.token, 'carol')).status).toBe(403);
});

it('never approves a circle request by silence even if a caller asks for allow on timeout', async () => {
  const gate = await ready();
  const g = grants(gate); g[0].require.gates[0].on_timeout = 'allow';
  const { ask } = await asker(g); await ask(); await settle(env);
  t += 120000; expect((await ask()).code).toBe('gate_denied');
});

it('fits invitation creation within the prepaid trust-change cost family', async () => {
  const gate = await make(); const counts = meter(env); counts.reset();
  const invitation = await invite(gate, 'bob'); const used = counts.read();
  expect(invitation.cost_microdollars).toBe(price('trust_change'));
  expect(used.doRequests, used.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests);
  expect(used.rowWrites + 3).toBeLessThanOrEqual(OPERATIONS.trust_change.rowWrites); // Later receipt, ledger and audit pruning.
});

it('is on in production, and the circles flag turns it off (owner decision 2026-12-17)', async () => {
  const { cleanCircleInput, circleGatesAvailable } = await import('./durable-objects/circle-gates.js');
  expect(circleGatesAvailable({ ENVIRONMENT: 'production' })).toBe(true);
  expect(() => cleanCircleInput({ n: 1 }, { ENVIRONMENT: 'production' })).not.toThrow();
  const off = { ENVIRONMENT: 'production', PROVIDER_FLAGS: '{"circles":false}' };
  expect(circleGatesAvailable(off)).toBe(false);
  expect(() => cleanCircleInput({ n: 1 }, off)).toThrow(/not available/);
  env.PROVIDER_FLAGS = '{"circles":false}';
  expect((await call(env, 'GET', '/api/public/config')).body.circles).toBe(false);
  delete env.PROVIDER_FLAGS;
  expect((await call(env, 'GET', '/api/public/config')).body.circles).toBe(true);
});

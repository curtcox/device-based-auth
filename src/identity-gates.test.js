// Gates whose members say who asks, not whether it may go ahead (^mp-identity-gate, spec/identity-checks.md).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { call, settle, testEnv } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { identityHelpers } from '../test-utils/identity.js';
import { pushBrowser, pushService } from '../test-utils/push.js';
import { identityQuestionDigest } from '../packages/verify/src/index.js';
import { DAY, MINUTE } from './utils/time.js';

let env, t;
const realNow = Date.now;
const DELETE = 'hashbin:content:delete';
const { asker, audit } = gateHelpers(() => env);
const { identityGate, confirmer, invite, accept, create, join, activate, circle, propose, inbox, vote } = identityHelpers(() => env);
const post = (auth, path, body, headers) => call(env, 'POST', path, { auth, body, headers });
beforeEach(async () => {
  t = realNow(); Date.now = () => t; env = await testEnv();
  for (const auth of ['alice', 'bob', 'carol', 'dave', 'operator']) await post(auth, '/api/v1/dev/deposit', { amount_microdollars: 5000000 });
});
afterEach(() => { Date.now = realNow; });

/** A device of alice's whose deletions need every one of `gates`; the first request is open. */
async function asked(...gates) {
  const site = await asker([{ actions: [DELETE], require: { gates: gates.map(gate => ({ any: [gate], timeout_s: 3600 })) } }]);
  const pending = await site.ask(); expect(pending.code).toBe('gate_pending'); await settle(env);
  return { ...site, pending };
}
const request = async () => (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items[0];
/** A circle of dave alone, which approves what is done. */
async function daveApproves(min_wait_s = 0) {
  const { id } = (await create({ n: 1, min_wait_s })).body;
  await join(id, 'dave', 'person'); await activate(id);
  return id;
}

describe('an identity gate', () => {
  it('asks who it is, takes a signed "yes", and tells the site how it was checked', async () => {
    const gate = await identityGate({ bob: 'person', carol: 'person' });
    const bob = await confirmer('bob');
    const { ask, pending } = await asked(gate);
    expect(pending.gate_request.words).toHaveLength(4);
    const seen = await bob.invite();
    expect(seen).toMatchObject({ kind: 'identity', label: 'Who knows Alice', n: 1, of: 2, on_deny: 'veto', identity_check: { question: { request: pending.gate_request.id, entry: 0, person: 'alice', purpose: 'authorize', action: DELETE, resource: null, audience: 'hashbin.org', device_name: 'Test device', words: pending.gate_request.words } } });
    expect(await identityQuestionDigest(seen.identity_check.question)).toBe(seen.identity_check.request_sha256);
    expect((await request()).words).toEqual(pending.gate_request.words);

    const at = Math.floor(t / 1000) - 30;
    expect((await bob.confirm({ at })).body).toMatchObject({ decision: 'allow', status: 'allowed' });
    expect(await ask()).toMatchObject({ allow: true, expires_in: 0, gates: [{ kind: 'identity', gate, by: 'answer', checked: [{ method: 'call_back', at }], approvers: [{ provider: 'dba', subject: 'bob', as: 'person' }], rule: { approvals: 1, people: 1, on_deny: 'veto', owner_votes: false, of: 2 } }] });
    // One request, never reused.
    expect((await ask()).code).toBe('gate_pending');
    const { items } = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body;
    expect(items.find(e => e.type === 'gate.approved')).toMatchObject({ method: 'call_back', receipt_sha256: expect.stringMatching(/^[\w-]{43}$/) });
  });

  it('takes no "yes" without a receipt that this device signed about this very question', async () => {
    const gate = await identityGate({ bob: 'person', carol: 'person' });
    const [bob, carol] = [await confirmer('bob'), await confirmer('carol')];
    await asked(gate);
    const { id, identity_check: { question } } = await bob.invite();
    expect((await bob.answer({ decision: 'allow' })).body.code).toBe('receipt_required');
    expect((await bob.answer({ decision: 'allow', receipt: 5 })).body.code).toBe('receipt_required');
    expect((await post('bob', `/api/v1/group-invites/${id}/answer`, { decision: 'allow', receipt: await bob.receipt(question) })).body.code).toBe('receipt_needs_device');
    const refused = async receipt => { const { status, body } = await bob.answer({ decision: 'allow', receipt }); expect([status, body.code]).toEqual([400, 'invalid_receipt']); return body.detail; };
    expect(await refused('no.a.jws')).toBe('invalid_format');
    expect(await refused(await carol.receipt(question))).toBe('key_mismatch');
    expect(await refused(await bob.receipt({ ...question, resource: 'something else' }))).toBe('wrong_request');
    expect(await refused(await bob.receipt({ ...question, words: ['amber', 'north', 'violin', 'kettle'] }))).toBe('wrong_request');
    expect(await refused(await bob.receipt(question, { at: Math.floor(t / 1000) - 600 }))).toBe('identity_check_expired');
    expect((await request()).status).toBe('pending');
    expect((await bob.confirm({ method: 'in_person' })).body.status).toBe('allowed');
  });

  it.each([['not_them', 'not_them'], ['wrong', 'wrong'], [undefined, 'wrong']])('stops at once on a "no" (%s), without a device, and tells the owner', async (reason, kept) => {
    const gate = await identityGate({ bob: 'person', carol: 'person', dave: 'person' }, { n: 2 });
    const carol = await confirmer('carol');
    const { ask } = await asked(gate);
    await carol.confirm();
    const [{ id }] = await inbox('bob');
    expect((await post('bob', `/api/v1/group-invites/${id}/answer`, { decision: 'deny', reason: 'maybe' })).body.code).toBe('invalid_answer');
    expect((await post('bob', `/api/v1/group-invites/${id}/answer`, { decision: 'deny', ...(reason ? { reason } : {}) })).body.status).toBe('denied');
    expect((await request()).entries[0].answer).toMatchObject({ decision: 'deny', reason: kept, member: { subject: 'bob' } });
    expect((await ask()).code).toBe('gate_denied');
  });

  it('tells the owner\'s browsers when somebody says it is not them, and the one asked how to check', async () => {
    const service = pushService(() => 201); env = await testEnv({ PUSH_FETCH: service.fetch });
    for (const auth of ['alice', 'bob', 'operator']) await post(auth, '/api/v1/dev/deposit', { amount_microdollars: 5000000 });
    const endpoint = who => `https://fcm.googleapis.com/fcm/send/${who}`;
    const browsers = { alice: await pushBrowser(endpoint('alice')), bob: await pushBrowser(endpoint('bob')) };
    for (const [auth, { subscription }] of Object.entries(browsers)) await post(auth, '/api/v1/push-subscriptions', { subscription, name: 'Laptop' });
    const last = async who => { await settle(env); const all = service.sent.filter(s => s.url === browsers[who].subscription.endpoint); return browsers[who].decrypt(all.at(-1).init.body); };
    await asked(await identityGate({ bob: 'person' }));
    expect(await last('bob')).toMatchObject({ title: 'Is it really them? “Who knows Alice”', body: expect.stringContaining('call them on a number you already have') });
    await post('bob', `/api/v1/group-invites/${(await inbox('bob'))[0].id}/answer`, { decision: 'deny', reason: 'not_them' });
    expect(await last('alice')).toMatchObject({ title: 'Someone you chose says it is not you', body: expect.stringContaining('hashbin:content:delete at hashbin.org, from Test device') });
  });

  it('tells the owner\'s browsers and email of a "yes" too, with who gave it and how they checked', async () => {
    const service = pushService(() => 201); env = await testEnv({ PUSH_FETCH: service.fetch });
    for (const auth of ['alice', 'bob', 'operator']) await post(auth, '/api/v1/dev/deposit', { amount_microdollars: 5000000 });
    const alice = await pushBrowser('https://fcm.googleapis.com/fcm/send/alice');
    await post('alice', '/api/v1/push-subscriptions', { subscription: alice.subscription, name: 'Laptop' });
    const bob = await confirmer('bob');
    await asked(await identityGate({ bob: 'person' }));
    await bob.confirm({ method: 'in_person' }); await settle(env);
    const told = await alice.decrypt(service.sent.filter(s => s.url === alice.subscription.endpoint).at(-1).init.body);
    expect(told.title).toMatch(/^bob confirmed it is you$/i);
    expect(told.body).toContain('checked in person that it is you who wants to hashbin:content:delete at hashbin.org, from Test device');
  });

  it('still stops when somebody says "not them" after enough others confirmed, until everything has settled', async () => {
    const gate = await identityGate({ bob: 'person', carol: 'person' }); const others = await daveApproves();
    const bob = await confirmer('bob');
    const { ask } = await asked(gate, others);
    await bob.confirm();
    const [{ id }] = await inbox('carol');
    expect((await post('carol', `/api/v1/group-invites/${id}/answer`, { decision: 'deny', reason: 'not_them' })).body.status).toBe('denied');
    expect((await ask()).code).toBe('gate_denied');
  });
});

describe('who may be a confirmer', () => {
  it('is only who accepted to confirm, which is another promise than approving', async () => {
    const { id } = (await post('alice', '/api/v1/gates', { kind: 'identity', label: 'Who knows Alice' })).body;
    expect((await post('alice', `/api/v1/circles/${id}/invitations`, { account: 'bob', label: 'Bob' }, { 'Idempotency-Key': 'x' })).body.code).toBe('invalid_member');
    const { token } = await invite(id, 'bob', 'person');
    expect((await post('bob', '/api/v1/circle-invitations/inspect', { token })).body.circle).toMatchObject({ kind: 'identity', n: 1, min_people: 1 });
    expect((await accept(token, 'bob', 'person')).body.code).toBe('invitation_kind_mismatch');
    expect((await accept(token, 'bob', 'person', 'identity')).status).toBe(200);
    expect((await call(env, 'GET', '/api/v1/circle-memberships', { auth: 'bob' })).body.items).toMatchObject([{ owner: 'alice', gate: id, kind: 'identity', as: 'person' }]);
    expect((await call(env, 'GET', '/api/v1/circles', { auth: 'alice' })).body.items).toMatchObject([{ id, kind: 'identity' }]);
  });

  it('is a software agent only where the owner lets it, and never in person', async () => {
    const gate = await identityGate({ bob: 'person', carol: 'agent' });
    const carol = await confirmer('carol'); const { ask } = await asked(gate);
    expect((await carol.confirm({ method: 'in_person' })).body.code).toBe('agent_not_in_person');
    expect((await carol.confirm()).body.status).toBe('pending');
    expect((await ask()).code).toBe('gate_pending');
    const bob = await confirmer('bob'); await bob.confirm();
    expect((await ask()).allow).toBe(true);

    const lax = await identityGate({ carol: 'agent' }, { min_people: 0 }); await asked(lax);
    expect((await carol.confirm()).body.status).toBe('allowed');
  });

  it('is asked nothing by a circle, and a circle\'s answer is none here', async () => {
    const gate = await identityGate({ bob: 'person' }); const approvers = await daveApproves();
    const { ask } = await asked(gate, approvers);
    expect((await inbox('dave'))[0].kind).toBeUndefined();
    expect(await vote('dave')).toBe('pending');
    expect((await ask()).code).toBe('gate_pending');
    const bob = await confirmer('bob'); await bob.confirm();
    expect((await ask()).gates.map(g => g.kind)).toEqual(['identity', 'circle']);
  });
});

describe('its settings', () => {
  it('are how many must confirm and how many of them are people', async () => {
    const make = body => post('alice', '/api/v1/gates', { kind: 'identity', label: 'Who knows Alice', ...body });
    expect((await make({ n: 3 })).body).toMatchObject({ kind: 'identity', state: 'pending', n: 3, min_people: 3, on_deny: 'veto', owner_votes: false, min_wait_s: 0 });
    expect((await make({ n: 2, min_people: 1 })).body.min_people).toBe(1);
    for (const body of [{ on_deny: 'vote' }, { owner_votes: true, n: 2 }, { min_wait_s: 60 }, { n: 6 }, { min_people: 2 }]) expect((await make(body)).body.code).toBe('invalid_gate');
    env.PROVIDER_FLAGS = '{"identity_gates":false}';
    expect((await make({})).body.code).toBe('gate_kind_not_available');
    env.PROVIDER_FLAGS = '{"circles":false}';
    expect((await make({})).body.code).toBe('gate_kind_not_available');
  });

  it('are off in production until P2PMFA makes receipts', async () => {
    env.ENVIRONMENT = 'production';
    expect((await call(env, 'GET', '/api/public/config')).body).toMatchObject({ circles: true, identity_gates: false });
  });

  it('get weaker only a day after everybody was told, and ending a waiting request', async () => {
    const id = await identityGate({ bob: 'person', carol: 'person' }, { n: 2 });
    const { ask } = await asked(id);
    expect((await propose(id, { on_deny: 'vote' }, 'a')).body.code).toBe('invalid_change');
    const lower = (await propose(id, { n: 1, min_people: 1 }, 'b')).body;
    expect(lower.status).toBe('announcing'); await settle(env);
    expect((await circle(id)).n).toBe(2);
    expect((await call(env, 'GET', '/api/v1/circle-notices', { auth: 'bob' })).body.items[0].summary).toMatchObject({ kind: 'identity', n: 1 });
    t += DAY + MINUTE;
    expect((await circle(id)).n).toBe(1);
    expect((await ask()).code).toBe('gate_pending');
  });
});

describe('how long a check counts', () => {
  it('is ten minutes: when the rest approves later, the request is refused and asking again starts a new one', async () => {
    const gate = await identityGate({ bob: 'person' }); const approvers = await daveApproves();
    const bob = await confirmer('bob'); const { ask, pending } = await asked(gate, approvers);
    await bob.confirm(); t += 10 * MINUTE + 1000;
    expect(await vote('dave')).toBe('denied');
    expect((await request()).entries.map(e => e.by)).toEqual(['identity_check_expired', 'answer']);
    expect(await audit('alice')).toContain('gate.denied');
    const again = await ask();
    expect(again.code).toBe('gate_pending'); expect(again.gate_request.id).not.toBe(pending.gate_request.id);
    expect(again.gate_request.words).not.toEqual(pending.gate_request.words);
  });

  it('says so to a site that finds out first', async () => {
    const gate = await identityGate({ bob: 'person' }); const approvers = await daveApproves(9 * 60);
    const bob = await confirmer('bob'); const { ask } = await asked(gate, approvers);
    await bob.confirm(); await vote('dave'); t += 10 * MINUTE + 1000;
    expect(await ask()).toMatchObject({ allow: false, code: 'identity_check_expired', reasons: ['identity_check_expired'] });
    expect((await ask()).code).toBe('gate_pending');
  });

  it('cannot be used up by a known wait: a check is refused until ten minutes before its end', async () => {
    const gate = await identityGate({ bob: 'person' }); const approvers = await daveApproves(30 * 60);
    const bob = await confirmer('bob'); const { ask } = await asked(gate, approvers);
    const early = await bob.confirm();
    expect(early.body).toMatchObject({ code: 'identity_check_too_early', confirm_from: t + 20 * MINUTE });
    await vote('dave'); t += 21 * MINUTE;
    expect((await bob.confirm()).status).toBe(200);
    t += 9 * MINUTE + 1000;
    expect((await ask()).allow).toBe(true);
  });

  it('runs out while others are awaited, and the same person may check again', async () => {
    const gate = await identityGate({ bob: 'person', carol: 'person' }, { n: 2 });
    const [bob, carol] = [await confirmer('bob'), await confirmer('carol')]; const { ask } = await asked(gate);
    await bob.confirm();
    expect((await bob.confirm()).body.code).toBe('already_answered');
    t += 10 * MINUTE + 1000;
    expect((await carol.confirm()).body.status).toBe('pending');
    expect((await bob.confirm()).body.status).toBe('allowed');
    expect((await ask()).gates[0].checked).toHaveLength(2);
  });
});

describe('what asks for it', () => {
  it('is also a site, by its policy or for one request', async () => {
    await identityGate({ bob: 'person', carol: 'person' }, { n: 2 });
    const { ask } = await asker([{ actions: [DELETE] }]);
    const two = { kinds: ['identity'], approvals: 2, people: 2, others_only: true };
    const pending = await ask(DELETE, undefined, undefined, [two]);
    expect(pending).toMatchObject({ code: 'gate_pending', extra_gates: [two], gate_request: { words: expect.any(Array) } }); await settle(env);
    for (const who of ['bob', 'carol']) expect((await (await confirmer(who)).confirm()).status).toBe(200);
    expect((await ask(DELETE, undefined, undefined, [two])).gates).toMatchObject([{ kind: 'identity', checked: [{}, {}], requirement: { extra: 0 } }]);
    expect((await ask(DELETE, undefined, undefined, [{ kinds: ['identity'], approvals: 3 }])).code).toBe('extra_gate_missing');
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { testEnv, call, runAlarms, setFunds, funds, meter, settleTally, newDevice, enroll, worker, ORIGIN } from '../test-utils/env.js';
import { createVerifier, createProof, decodeJws } from '../packages/verify/src/index.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price, floorPrice } from './utils/pricing.js';

// Account changes pushed to the owner's own audiences (task ^account-change-events, spec/events.md §5a).
const HOOK = 'https://hashbin.org/hooks/dba';
let env; let sent; let answer; let t; const realNow = Date.now;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  sent = []; answer = () => new Response('ok');
  env = await testEnv({ WEBHOOK_FETCH: async (url, init) => { sent.push({ url, body: init.body, ...decodeJws(init.body).payload }); return answer(url); } });
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; vi.restoreAllMocks(); });

const patch = (body, { auth = 'operator', name = 'hashbin.org' } = {}) => call(env, 'PATCH', `/api/v1/audiences/${name}`, { auth, body });
const makeKey = (auth = 'operator') => call(env, 'POST', '/api/v1/keys', { auth, body: { name: 'a secret label', scopes: ['account:read'] } });
const changes = () => sent.filter(e => e.type === 'account.changed');
const types = () => changes().map(e => `${e.url} ${e.entries.map(x => x.type).join()}`);
const audit = async (auth = 'operator') => (await call(env, 'GET', '/api/v1/audit', { auth })).body.items;
/** Turn it on and forget the first event. */
async function on(name = 'hashbin.org', url = HOOK) {
  const r = await patch({ revocation_webhook: url, account_events: true }, { name });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await runAlarms(env); sent.length = 0;
}

describe('opting in', () => {
  it('needs a webhook, is the owner\'s to set, and is not public', async () => {
    expect((await patch({ account_events: true })).body.code).toBe('no_webhook');
    expect((await patch({ account_events: true, revocation_webhook: null })).body.code).toBe('no_webhook');
    expect((await patch({ account_events: 'yes', revocation_webhook: HOOK })).body.code).toBe('invalid_account_events');
    expect((await patch({ account_events: true, revocation_webhook: HOOK }, { auth: 'alice' })).status).toBe(403);
    expect((await patch({ account_events: true, revocation_webhook: HOOK })).body.account_events).toBe(true);
    expect((await call(env, 'GET', '/api/v1/audiences/hashbin.org')).body).not.toHaveProperty('account_events');
    expect((await call(env, 'GET', '/api/v1/audiences?mine=1', { auth: 'operator' })).body.items.find(a => a.name === 'hashbin.org').account_events).toBe(true);
    await runAlarms(env);
    expect(types()).toEqual([`${HOOK} account_events.enabled`]);
  });

  it('needs a recent sign-in to turn on, not to keep or turn off', async () => {
    const device = await newDevice();
    const { approve } = await enroll(env, 'operator', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:audiences:write'] }] });
    const credential = approve.body.credential; const path = '/api/v1/audiences/hashbin.org';
    let nonce;
    const asDevice = async body => {
      const send = async () => call(env, 'PATCH', path, { auth: `DBA ${credential}`, body, headers: { DPoP: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'PATCH', url: `${ORIGIN}${path}`, credential, nonce, now: Math.floor(t / 1000) }) } });
      const r = await send();
      if (r.body.code !== 'use_dpop_nonce') return r;
      nonce = r.headers.get('DPoP-Nonce'); return send();
    };
    const refused = await asDevice({ revocation_webhook: HOOK, account_events: true });
    expect(refused.body.code, JSON.stringify(refused.body)).toBe('reverification_required');
    await on();
    expect((await asDevice({ account_events: true })).status).toBe(200);
    expect((await asDevice({ account_events: false })).status).toBe(200);
    await runAlarms(env);
    expect(types()).toEqual([`${HOOK} account_events.disabled`]);
  });

  it('tells the old address when it is turned off, or its webhook is replaced or removed', async () => {
    await on();
    await patch({ revocation_webhook: 'https://hashbin.org/new' }); await runAlarms(env);
    expect(types().sort()).toEqual([`${HOOK} account_events.webhook_changed`, 'https://hashbin.org/new account_events.webhook_changed']);
    sent.length = 0;
    expect((await patch({ revocation_webhook: null })).body.account_events).toBe(false); await runAlarms(env);
    expect(types()).toEqual(['https://hashbin.org/new account_events.disabled']);
    sent.length = 0;
    await patch({ revocation_webhook: HOOK }); await makeKey(); await runAlarms(env);
    expect(changes()).toEqual([]);
  });

  it('is left alone by other edits to the audience', async () => {
    await on();
    expect((await patch({ description: 'Pastes' })).body.account_events).toBe(true); await runAlarms(env);
    expect(changes()).toEqual([]);
  });
});

describe('what is pushed', () => {
  it('sends the audit entry\'s id, type and time, and nothing else, for the receiver to verify', async () => {
    await on();
    await makeKey();
    expect(sent).toEqual([]); // the change itself never waits on an endpoint
    await runAlarms(env);
    const entry = (await audit()).find(e => e.type === 'key.created');
    const { url: _u, body, ...payload } = changes()[0];
    expect(payload).toEqual({ iss: ORIGIN, aud: 'hashbin.org', iat: t / 1000, jti: expect.any(String), type: 'account.changed', account: 'operator', entries: [{ id: entry.id, type: 'key.created', at: t / 1000 }] });
    const verifier = createVerifier({ issuer: ORIGIN, audience: 'hashbin.org', fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    expect(await verifier.handleEvent(body)).toMatchObject({ ok: true, type: 'account.changed' });
  });

  it('sends security changes only: gates, recovery codes, raised limits, dba:* credentials', async () => {
    await on();
    const auth = 'operator';
    const expectSent = async (want, what) => { await runAlarms(env); expect(changes().flatMap(e => e.entries.map(x => x.type)), what).toEqual(want); sent.length = 0; t += 1000; };
    await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth }); await expectSent(['recovery_codes.created'], 'codes');
    await call(env, 'PATCH', '/api/v1/account/settings', { auth, body: { max_issues_per_day: 400 } }); await expectSent([], 'a lowered limit');
    await call(env, 'PATCH', '/api/v1/account/settings', { auth, body: { max_issues_per_day: 600 } }); await expectSent(['settings.changed'], 'a raised limit');
    await call(env, 'PATCH', '/api/v1/account/settings', { auth, body: { security_email: 'off' } }); await expectSent(['settings.changed'], 'emails turned off');
    await enroll(env, auth, await newDevice()); await expectSent([], 'an ordinary credential');
    await enroll(env, auth, await newDevice(), { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:account:read'] }] }); await expectSent(['credential.issued'], 'a dba:* credential');
    const gate = await call(env, 'POST', '/api/v1/gates', { auth, body: { kind: 'totp', label: 'Phone' } });
    expect(gate.status, JSON.stringify(gate.body)).toBeLessThan(300);
    await expectSent([], 'a gate that is not set up yet');
    await call(env, 'DELETE', `/api/v1/gates/${gate.body.id}`, { auth }); await expectSent(['gate.deleted'], 'a removed gate');
  });

  it('never tells an audience about another account, even one left in the account\'s list', async () => {
    await on();
    await makeKey('alice');
    await env.ACCOUNTS.get('alice').storage.put('acctev', { audiences: ['hashbin.org'] });
    await makeKey('alice'); await runAlarms(env);
    expect(changes()).toEqual([]);
  });
});

describe('delivery', () => {
  it('retries after 1 minute, 10 minutes and 1 hour to the same address, charged once, then records giving up', async () => {
    await on();
    const before = await funds(env, 'operator');
    answer = () => new Response(null, { status: 503 });
    await makeKey(); await runAlarms(env);
    // A replaced webhook does not redirect what was already on its way.
    const registry = env.REGISTRY.get('global').storage;
    await registry.put('aud:hashbin.org', { ...await registry.get('aud:hashbin.org'), revocation_webhook: 'https://hashbin.org/quiet' });
    for (const minutes of [1, 10, 60]) { t += minutes * 60000; await runAlarms(env); }
    expect(types()).toEqual(Array(4).fill(`${HOOK} key.created`));
    expect(new Set(changes().map(e => e.entries[0].id)).size).toBe(1);
    expect(before - await funds(env, 'operator')).toBe(price('account_event'));
    t += 86400000; await runAlarms(env);
    expect(changes()).toHaveLength(4);
    expect((await audit())[0]).toMatchObject({ type: 'account_events.failed', audience: 'hashbin.org' });
  });

  it('charges one event per audience', async () => {
    await on(); await on('cronly.org', 'https://cronly.org/hooks/dba');
    const before = await funds(env, 'operator');
    await makeKey(); await runAlarms(env);
    expect(changes().map(e => e.aud).sort()).toEqual(['cronly.org', 'hashbin.org']);
    expect(before - await funds(env, 'operator')).toBe(2 * price('account_event'));
  });

  it('with no balance the change still happens, and the unpaid event is recorded, not sent', async () => {
    await on();
    await setFunds(env, 'operator', 0);
    expect((await makeKey()).status).toBeLessThan(300);
    await runAlarms(env);
    expect(changes()).toEqual([]);
    const object = env.ACCOUNTS.get('operator');
    expect([...(await object.storage.list({ prefix: 'audit:' })).values()].map(e => e.type)).toEqual(expect.arrayContaining(['key.created', 'account_events.unpaid']));
    expect((await object.storage.list({ prefix: 'acev:' })).size).toBe(0);
  });

  it('keeps an event while the registry cannot be reached', async () => {
    await on();
    const object = env.ACCOUNTS.get('operator'); const registry = env.REGISTRY;
    await makeKey();
    object.env = { ...env, REGISTRY: { ...registry, idFromName: () => { throw new Error('down'); }, get: () => { throw new Error('down'); } } };
    expect(await object.deliverAccountEvents(t)).toBe(t + 60000);
    object.env = env;
    await object.deliverAccountEvents(t);
    expect(types()).toEqual([`${HOOK} key.created`]);
  });
});

describe('cost', () => {
  it.each([15, 31])('fits its counts and sits at its floor price (January %i)', async day => {
    t = Date.UTC(2026, 0, day, 12);
    await on();
    const m = meter(env); const object = env.ACCOUNTS.get('operator');
    answer = () => new Response(null, { status: 503 });
    const push = async () => {
      await object.tx(tx => object.queueAccountEvent(tx, t, { id: `evt_${t}`, type: 'key.created', at: t }));
      for (const minutes of [0, 1, 10, 60]) { t += minutes * 60000; await object.deliverAccountEvents(t); }
    };
    await push();
    t += 86400000; await settleTally(env); m.reset(); sent.length = 0;
    await push();
    expect(changes()).toHaveLength(4);
    const got = m.read();
    // Each round is an alarm (1 DO request); the give-up audit row is deleted by compaction later.
    expect(got.doRequests + 4).toBeLessThanOrEqual(OPERATIONS.account_event.doRequests);
    expect(got.rowWrites + 1).toBeLessThanOrEqual(OPERATIONS.account_event.rowWrites);
    expect(price('account_event')).toBe(floorPrice('account_event'));
  });

  it('turning it on fits the audience price', async () => {
    const m = meter(env);
    await patch({ description: 'x' }); t += 86400000; await settleTally(env); m.reset();
    await patch({ revocation_webhook: HOOK, account_events: true });
    const got = m.read();
    // The first event's own row is paid by that event; the audit, ledger and receipt rows are deleted later.
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.audience.doRequests);
    expect(got.rowWrites - 1 + 3).toBeLessThanOrEqual(OPERATIONS.audience.rowWrites);
  });
});

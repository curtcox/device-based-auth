import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, meter, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { createFakeDirectory } from '../test-utils/fakes/google-directory.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { diff } from './providers/platform/directory-google.js';

// STATUS B17 VX7 G6, B16 GO2 (directory-google.js): a workspace link's Google Directory sync reads
// named groups daily as a Groups Reader admin and writes what changed into the customer's roster,
// which group gates and require.google read; losing a membership offboards.

const SA = 'dba-dir@my-project.iam.gserviceaccount.com';
const GROUP_SCOPE = 'https://www.googleapis.com/auth/admin.directory.group.readonly';
const CUSTOMER_SCOPE = 'https://www.googleapis.com/auth/admin.directory.customer.readonly';
const CUSTOMER = 'C01abc23d';
const RELEASE = '03ep43zb2k1v4hl';
const HOUR = 3600_000; const DAY = 24 * HOUR;
const ALICE = '1001001'; const BOB = '1002002'; const CAROL = '1003003'; const DAVE = '1004004';
const workspace = (scopes = [GROUP_SCOPE, CUSTOMER_SCOPE]) => ({
  provider: 'google', name: 'Directory', kinds: ['workspace'],
  target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', service_account: SA, domains: ['example.com'], delegated_scopes: scopes }
});
let env; let sts; let dir; let t; const realNow = Date.now;

const balance = async (who = 'alice') => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;
const memberships = async who => (await call(env, 'GET', '/api/v1/memberships', { auth: who })).body.items.filter(r => r.live).map(r => r.group ?? '').sort();
const sync = (link, body = { admin: 'admin@example.com', groups: ['release@example.com'] }, query = '', who = 'alice') => call(env, 'PUT', `/api/v1/google/directory/${link}${query}`, { auth: who, body });
async function drain() { for (let i = 0; i < 6; i++) { t += 1000; await runAlarms(env); } }
async function liveLink(body = workspace(), who = 'alice') {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: who, body })).body;
  sts.rules.push({ provider: 'google', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: who })).body.status).toBe('live');
  return link;
}
const linkGoogle = (who, subject) => call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: { provider: 'google', subject } });

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  env = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ google_directory: true }) });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.delegations.push({ client: SA, scopes: [GROUP_SCOPE, CUSTOMER_SCOPE] });
  dir = createFakeDirectory({ customer: CUSTOMER });
  dir.addGroup('release@example.com', RELEASE);
  dir.addMember(RELEASE, { id: ALICE, email: 'alice@example.com' });
  dir.addMember(RELEASE, { id: BOB, email: 'bob@example.com' });
  dir.addMember(RELEASE, { id: CAROL, email: 'carol@partner.example' });
  dir.addMember(RELEASE, { id: 'nested-group', email: 'eng@example.com', type: 'GROUP' });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher, dir.fetcher);
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 2_000_000 } });
  await linkGoogle('alice', ALICE);
});
afterEach(() => { Date.now = realNow; });

describe('Google Directory sync on workspace links (G6)', () => {
  it('reads the groups as the admin and fills the roster that group gates and memberships use', async () => {
    const link = await liveLink();
    expect((await sync(link.id, undefined, '?dry_run=1')).body).toMatchObject({ dry_run: true, price_microdollars: price('trust_change') });
    const before = await balance();
    const on = await sync(link.id);
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toMatchObject({ link_id: link.id, status: 'live', customer_id: CUSTOMER, groups: [{ id: RELEASE, email: 'release@example.com', members: null }] });
    expect(before - await balance()).toBe(price('trust_change'));
    expect(sts.signed.at(-1).payload).toMatchObject({ sub: 'admin@example.com', scope: [CUSTOMER_SCOPE, GROUP_SCOPE].join(' ') });

    const paid = await balance();
    await drain();
    // Group facts for Alice, Bob and Carol; organisation facts only for the example.com users.
    expect(paid - await balance()).toBe(price('directory_sync') + 5 * price('directory_fact'));
    expect(await memberships('alice')).toEqual(['', RELEASE]);
    const shown = (await call(env, 'GET', `/api/v1/google/directory/${link.id}`, { auth: 'alice' })).body;
    expect(shown).toMatchObject({ status: 'live', groups: [{ id: RELEASE, members: 3 }], last_sync_at: expect.any(Number), next_sync_at: expect.any(Number) });
    expect(JSON.stringify(shown)).not.toContain(BOB);
    expect(dir.requests.some(r => r.search.includes('includeDerivedMembership=true'))).toBe(true);

    // Alice may now point a gate at her Workspace's release group; Bob, linking later, is seeded.
    const gate = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'Release', provider: 'google', org: CUSTOMER, group: RELEASE, n: 1 } });
    expect(gate.status, JSON.stringify(gate.body)).toBe(200);
    expect(gate.body).toMatchObject({ provider: 'google', org: CUSTOMER, group: RELEASE });
    await linkGoogle('bob', BOB);
    expect(await memberships('bob')).toEqual(['', RELEASE]);
  });

  it('writes removals and suspensions at once, refreshes every other day, and charges each run', async () => {
    const link = await liveLink();
    await sync(link.id);
    await drain();
    dir.removeMember(RELEASE, ALICE);
    dir.addMember(RELEASE, { id: BOB, email: 'bob@example.com', status: 'SUSPENDED' });
    dir.addMember(RELEASE, { id: DAVE, email: 'dave@example.com' });
    const before = await balance();
    t += DAY;
    await drain();
    // Alice leaves the group (her organisation fact lapses on its own), Bob is out of both, Dave is in both.
    expect(before - await balance()).toBe(price('directory_sync') + 5 * price('directory_fact'));
    expect(await memberships('alice')).toEqual(['']);
    await linkGoogle('bob', BOB);
    expect(await memberships('bob')).toEqual([]);

    // Two days on, the remaining facts are rewritten before they lapse; Alice's organisation fact lapses.
    const second = await balance();
    t += DAY;
    await drain();
    expect(second - await balance()).toBe(price('directory_sync') + price('directory_fact')); // Carol's two-day-old group fact; Dave's waits
    t += DAY;
    await drain();
    expect(await memberships('alice')).toEqual([]);
  });

  it('refuses links, admins and groups it cannot use', async () => {
    const noCustomer = await liveLink(workspace([GROUP_SCOPE]));
    expect((await sync(noCustomer.id)).body.code).toBe('scope_not_delegated');
    const link = await liveLink();
    expect((await sync(link.id, { admin: 'someone', groups: ['release@example.com'] })).body.code).toBe('invalid_directory');
    expect((await sync(link.id, { admin: 'admin@example.com', groups: [] })).body.code).toBe('invalid_directory');
    expect((await sync(link.id, { admin: 'admin@other.example', groups: ['release@example.com'] })).body.code).toBe('mailbox_not_in_link');
    expect((await sync(link.id, { admin: 'alice@example.com', groups: ['release@example.com'] })).body.code).toBe('directory_refused');
    expect((await sync(link.id, { admin: 'admin@example.com', groups: ['nobody@example.com'] })).body.code).toBe('unknown_group');
    expect((await call(env, 'GET', `/api/v1/google/directory/${link.id}`, { auth: 'alice' })).body).toMatchObject({ link_id: link.id, status: 'off' });
    expect((await call(env, 'GET', `/api/v1/google/directory/${link.id}`, { auth: 'bob' })).status).toBe(404);
    env.PROVIDER_FLAGS = JSON.stringify({ google_directory: false });
    expect((await sync(link.id)).status).toBe(503);
  });

  it('stops on DELETE, a deleted link or an empty balance, and the facts lapse', async () => {
    const link = await liveLink();
    await sync(link.id);
    await drain();
    expect((await call(env, 'DELETE', `/api/v1/google/directory/${link.id}`, { auth: 'alice' })).body).toMatchObject({ stopped: true });
    await drain();
    const storage = env.PROVIDERS_DO.get(env.PROVIDERS_DO.idFromName(`google:link:${link.id}`)).storage;
    expect([...(await storage.list({ prefix: 'dir:' })).keys()]).toEqual([]);
    t += 3 * DAY + 1000;
    expect(await memberships('alice')).toEqual([]);

    await sync(link.id);
    await drain();
    expect(await memberships('alice')).toEqual(['', RELEASE]);
    expect((await call(env, 'DELETE', `/api/v1/links/${link.id}`, { auth: 'alice' })).status).toBe(200);
    t += DAY;
    await drain();
    expect((await storage.get('dir:config'))).toMatchObject({ status: 'stopped', stopped_reason: 'not_found' });

    // Carol's balance pays for her link and turning the sync on, not for its first run.
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'carol', body: { amount_microdollars: 300 } });
    const other = await liveLink(workspace(), 'carol');
    expect((await sync(other.id, undefined, '', 'carol')).status).toBe(200);
    expect(await balance('carol')).toBeLessThan(price('directory_sync') + 5 * price('directory_fact'));
    await drain();
    const shown = (await call(env, 'GET', `/api/v1/google/directory/${other.id}`, { auth: 'carol' })).body;
    expect(shown).toMatchObject({ status: 'stopped', stopped_reason: 'insufficient_balance' });
  });

  it('fits directory_fact per fact written, and compares snapshots without writing what holds', async () => {
    const link = await liveLink();
    await sync(link.id);
    t += 1000; await runAlarms(env); // the run: charge, snapshot and the batch row
    const m = meter(env);
    t += 1000; await runAlarms(env); // the batch: five facts
    const got = m.read();
    expect(got.doRequests).toBeLessThanOrEqual(5 * OPERATIONS.directory_fact.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(5 * (OPERATIONS.directory_fact.rowWrites - 2));

    const config = { groups: [{ id: 'g1' }] };
    const snapshot = new Map([['dir:u:1', { g: { g1: t } }]]);
    const read = { groups: [{ id: 'g1', complete: false, members: new Map() }] };
    expect(diff(config, read, new Set(), snapshot, t + HOUR)).toEqual({ facts: [], rows: new Map() }); // an incomplete read removes nobody
  });
});

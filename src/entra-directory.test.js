import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { createFakeEntraDirectory } from '../test-utils/fakes/entra-directory.js';
import { price } from './utils/pricing.js';

// STATUS B17 VX7 G6, B15 MS2 (directory-entra.js): an Azure graph link's Entra group sync reads
// named groups daily with an app-only Graph token and writes what changed into the tenant's
// roster, which group gates and require.entra read; losing a membership offboards.

const TID = '11111111-2222-3333-4444-555555555555';
const CID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
const SRE = '0f9e8d7c-6b5a-4938-a271-605f4e3d2c1b';
const OPS = '1a2b3c4d-5e6f-4a0b-9c8d-7e6f5a4b3c2d';
const ALICE = 'a0000000-0000-4000-8000-000000000001'; const BOB = 'b0000000-0000-4000-8000-000000000002';
const GUEST = 'c0000000-0000-4000-8000-000000000003'; const DAVE = 'd0000000-0000-4000-8000-000000000004';
const DAY = 86_400_000;
const azure = (kinds = ['graph']) => ({ provider: 'microsoft', name: 'Entra', kinds, target: { tenant_id: TID, client_id: CID } });
let env; let sts; let graph; let t; const realNow = Date.now;

const balance = async (who = 'alice') => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;
const memberships = async who => (await call(env, 'GET', '/api/v1/memberships', { auth: who })).body.items.filter(r => r.live).map(r => r.group ?? '').sort();
const sync = (link, body = { groups: [SRE] }, who = 'alice') => call(env, 'PUT', `/api/v1/microsoft/directory/${link}`, { auth: who, body });
const shown = (link, who = 'alice') => call(env, 'GET', `/api/v1/microsoft/directory/${link}`, { auth: who });
async function drain() { for (let i = 0; i < 15; i++) { t += 1000; await runAlarms(env); } }
async function liveLink(body = azure(), who = 'alice') {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: who, body })).body;
  sts.rules.push({ provider: 'microsoft', tenant: TID, client_id: CID, exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: who })).body.status).toBe('live');
  return link;
}
const linkEntra = (who, subject) => call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: { provider: 'microsoft', instance: TID, subject } });

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  env = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ entra_directory: true }) });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  graph = createFakeEntraDirectory();
  graph.addGroup(SRE, 'SRE on call');
  graph.addGroup(OPS, 'Ops');
  graph.addMember(SRE, { id: ALICE });
  graph.addMember(SRE, { id: BOB });
  graph.addMember(SRE, { id: GUEST, userType: 'Guest' });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher, graph.fetcher);
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 2_000_000 } });
  await linkEntra('alice', ALICE);
});
afterEach(() => { Date.now = realNow; });

describe('Entra group sync on Azure graph links (G6)', () => {
  it('reads the groups app-only and fills the tenant roster that group gates and memberships use', async () => {
    const link = await liveLink();
    const before = await balance();
    const on = await sync(link.id, { groups: [SRE.toUpperCase()] });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toMatchObject({ link_id: link.id, status: 'live', tenant_id: TID, groups: [{ id: SRE, name: 'SRE on call', members: null }] });
    expect(on.body).not.toHaveProperty('admin');
    expect(before - await balance()).toBe(price('trust_change'));

    const paid = await balance();
    await drain();
    // Group and organisation facts for Alice and Bob; the guest is skipped.
    expect(paid - await balance()).toBe(price('directory_sync') + 4 * price('directory_fact'));
    expect(await memberships('alice')).toEqual(['', SRE]);
    const view = (await shown(link.id)).body;
    expect(view).toMatchObject({ status: 'live', groups: [{ id: SRE, members: 2 }], next_sync_at: expect.any(Number) });
    expect(JSON.stringify(view)).not.toContain(BOB);
    expect(graph.requests.some(r => r.path.endsWith('/transitiveMembers/microsoft.graph.user') && r.search.includes('accountEnabled'))).toBe(true);

    const gate = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'SRE', provider: 'entra', org: TID, group: SRE, n: 1 } });
    expect(gate.status, JSON.stringify(gate.body)).toBe(200);
    await linkEntra('bob', BOB);
    expect(await memberships('bob')).toEqual(['', SRE]);
  });

  it('writes leavers and disabled accounts at once, pages through members, and a deleted group empties', async () => {
    for (let i = 0; i < 210; i++) graph.addMember(OPS, { id: `e0000000-0000-4000-8000-${String(i).padStart(12, '0')}` });
    graph.addMember(OPS, { id: ALICE });
    const link = await liveLink();
    await sync(link.id, { groups: [SRE, OPS] });
    await drain();
    expect(await memberships('alice')).toEqual(['', SRE, OPS].sort());
    expect((await shown(link.id)).body.groups.find(g => g.id === OPS).members).toBe(211);
    expect(graph.requests.some(r => r.search.includes('skiptoken'))).toBe(true);

    graph.removeMember(SRE, ALICE);
    graph.addMember(SRE, { id: BOB, accountEnabled: false });
    graph.addMember(SRE, { id: DAVE });
    graph.deleteGroup(OPS);
    t += DAY;
    await drain();
    // Alice keeps her organisation fact until it lapses; Bob is out at once.
    expect(await memberships('alice')).toEqual(['']);
    await linkEntra('bob', BOB);
    expect(await memberships('bob')).toEqual([]);
    t += 3 * DAY;
    await drain();
    expect(await memberships('alice')).toEqual([]);
  });

  it('refuses links and groups it cannot use', async () => {
    const foundry = await liveLink(azure(['management']));
    expect((await sync(foundry.id)).body.code).toBe('operation_not_allowed');
    const link = await liveLink();
    expect((await sync(link.id, { groups: ['not-a-guid'] })).body.code).toBe('invalid_directory');
    expect((await sync(link.id, { groups: [] })).body.code).toBe('invalid_directory');
    expect((await sync(link.id, { groups: [DAVE] })).body.code).toBe('unknown_group');
    graph.state.refuse = true;
    expect((await sync(link.id)).body.code).toBe('directory_refused');
    expect((await shown(link.id)).body).toMatchObject({ link_id: link.id, status: 'off' });
    expect((await shown(link.id, 'bob')).status).toBe(404);
    env.PROVIDER_FLAGS = JSON.stringify({ entra_directory: false });
    expect((await sync(link.id)).status).toBe(503);
  });

  it('stops when the permission is withdrawn or on DELETE, and the facts lapse', async () => {
    const link = await liveLink();
    await sync(link.id);
    await drain();
    graph.state.refuse = true;
    t += DAY;
    await drain();
    expect((await shown(link.id)).body).toMatchObject({ status: 'stopped', stopped_reason: 'directory_refused' });
    t += 2 * DAY;
    expect(await memberships('alice')).toEqual([]);

    graph.state.refuse = false;
    await sync(link.id);
    await drain();
    expect(await memberships('alice')).toEqual(['', SRE]);
    expect((await call(env, 'DELETE', `/api/v1/microsoft/directory/${link.id}`, { auth: 'alice' })).body).toMatchObject({ stopped: true });
    expect((await shown(link.id)).body.status).toBe('off');
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms } from '../test-utils/env.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { price } from './utils/pricing.js';

// STATUS B12 GH7, B17 VX7 G6 (directory-github.js): GitHub's daily membership reconcile reads an
// organisation installation's members (owners as role admin) and named teams with a members:read
// installation token, and writes what changed into the organisation's roster, repairing what the
// membership webhooks missed or never said (who was already a member at install time).

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const DAY = 86_400_000;
const ORG = '5001';
let env; let gh; let t; const realNow = Date.now;

const balance = async (who = 'alice') => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;
const memberships = async who => (await call(env, 'GET', '/api/v1/memberships', { auth: who })).body.items
  .filter(r => r.live).map(r => `${r.group ?? ''}${r.role ? `:${r.role}` : ''}`).sort();
const sync = (body = { groups: ['sre'] }, who = 'alice', id = 1001) => call(env, 'PUT', `/api/v1/github/directory/${id}`, { auth: who, body });
const shown = (who = 'alice', id = 1001) => call(env, 'GET', `/api/v1/github/directory/${id}`, { auth: who });
const linkGithub = (who, subject) => call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: { provider: 'github', subject } });
const connect = (who, code, installation_id = 1001) => call(env, 'POST', '/api/v1/github/installations', { auth: who, body: { installation_id, code } });
async function drain() { for (let i = 0; i < 15; i++) { t += 1000; await runAlarms(env); } }

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  gh = await createFakeGithub({ now: () => t });
  gh.addInstallation({ id: 1001, account: { id: 5001, login: 'acme', type: 'Organization' } });
  gh.addInstallation({ id: 1002, account: { id: 6001, login: 'alice-gh', type: 'User' } });
  gh.addInstallation({ id: 1003, account: { id: 7001, login: 'quiet', type: 'Organization' }, permissions: { metadata: 'read', contents: 'read' } });
  gh.addOrgMember('acme', 42, 'admin');
  gh.addOrgMember('acme', 43);
  gh.addOrgMember('acme', 44);
  gh.addTeam('acme', { id: 4242, slug: 'sre', name: 'SRE' });
  gh.addTeam('acme', { id: 777, slug: 'release-eng' });
  gh.addTeamMember('acme', 'sre', 42);
  gh.addTeamMember('acme', 'sre', 43);
  for (const [code, ids] of [['code_alice', [1001]], ['code_bob', [1001]]]) gh.addOAuthCode(code, { user: { id: code === 'code_alice' ? 42 : 43, login: code }, installation_ids: ids });
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ github_app: true, github_directory: true }),
    GITHUB_APP_ID: gh.appId, GITHUB_APP_SLUG: 'dba-test-app', GITHUB_APP_PRIVATE_KEY: gh.appPrivateKeyPem,
    GITHUB_CLIENT_ID: gh.clientId, GITHUB_CLIENT_SECRET: gh.clientSecret, GITHUB_WEBHOOK_SECRET: gh.webhookSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY, PROVIDER_FETCH: gh.fetcher
  });
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 2_000_000 } });
  expect((await connect('alice', 'code_alice')).status).toBe(200);
  await linkGithub('alice', '42');
});
afterEach(() => { Date.now = realNow; });

describe('GitHub daily membership reconcile (GH7, G6)', () => {
  it('fills an installed organisation\'s roster with its members, owners and named teams', async () => {
    const before = await balance();
    const on = await sync({ groups: ['SRE'] });
    expect(on.status, JSON.stringify(on.body)).toBe(200);
    expect(on.body).toMatchObject({ installation_id: '1001', org_id: ORG, status: 'live', groups: [{ id: '4242', slug: 'sre', name: 'SRE', members: null }] });
    expect(before - await balance()).toBe(price('trust_change'));

    const paid = await balance();
    await drain();
    // Organisation facts for 42 (admin), 43 and 44; team facts for 42 and 43.
    expect(paid - await balance()).toBe(price('directory_sync') + 5 * price('directory_fact'));
    expect(await memberships('alice')).toEqual(['4242', ':admin']);
    const view = (await shown()).body;
    expect(view).toMatchObject({ org_members: 3, groups: [{ id: '4242', members: 2 }], next_sync_at: expect.any(Number) });
    expect(JSON.stringify(view)).not.toMatch(/\b4[34]\b/);
    // The token was narrowed to members:read.
    expect([...gh.installTokens.values()].every(tok => JSON.stringify(tok.permissions) === '{"members":"read"}')).toBe(true);

    // Someone who links later is seeded from the roster; a gate on the team finds approvers.
    await linkGithub('bob', '43');
    expect(await memberships('bob')).toEqual(['', '4242']);
    const gate = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'SRE', provider: 'github', org: ORG, group: '4242', n: 1 } });
    expect(gate.status, JSON.stringify(gate.body)).toBe(200);

    // The next day nothing changed, so only the run is charged.
    const quiet = await balance();
    t += DAY;
    await drain();
    expect(quiet - await balance()).toBe(price('directory_sync'));
  });

  it('writes leavers and role changes at once, pages, follows a renamed team and empties a deleted one', async () => {
    for (let i = 0; i < 150; i++) gh.addOrgMember('acme', 100_000 + i);
    gh.addTeamMember('acme', 'release-eng', 42);
    await sync({ groups: ['sre', 'release-eng'] });
    await drain();
    expect((await shown()).body.org_members).toBe(153);
    expect(gh.requests.some(r => r.url.includes('/orgs/acme/members') && r.url.includes('page=2'))).toBe(true);
    await linkGithub('bob', '43');
    expect(await memberships('bob')).toEqual(['', '4242']);

    // A missed webhook: 43 left; 42 is no longer an owner; release-eng was renamed, then sre deleted.
    gh.removeOrgMember('acme', 43);
    gh.addOrgMember('acme', 42, 'member');
    gh.renameTeam('acme', 'release-eng', 'releases');
    gh.deleteTeam('acme', 'sre');
    // A new team takes the deleted one's slug: its members are not the old team's.
    gh.addTeam('acme', { id: 9999, slug: 'sre' });
    gh.addTeamMember('acme', 'sre', 42);
    t += DAY;
    await drain();
    expect(await memberships('bob')).toEqual([]);
    expect(await memberships('alice')).toEqual(['', '777']);
  });

  it('keeps webhook facts for 3 days and the reconcile keeps them alive', async () => {
    const raw = JSON.stringify({ action: 'member_added', organization: { id: 5001, login: 'acme' }, membership: { role: 'member', user: { id: 42 } } });
    const hook = await call(env, 'POST', '/api/v1/github/webhook', { headers: { 'X-GitHub-Event': 'organization', 'X-GitHub-Delivery': 'd-1', 'X-Hub-Signature-256': await gh.signWebhook(raw) }, body: raw });
    expect(hook.status, JSON.stringify(hook.body)).toBe(200);
    t += 2 * DAY;
    expect(await memberships('alice')).toEqual(['']);
    t += 2 * DAY;
    expect(await memberships('alice')).toEqual([]);

    await sync({ groups: [] });
    for (let day = 0; day < 6; day++) { t += DAY; await drain(); }
    expect(await memberships('alice')).toEqual([':admin']);
  });

  it('refuses installations, teams and accounts it cannot use', async () => {
    for (const id of [1002, 1003]) {
      gh.addOAuthCode(`code_${id}`, { user: { id: 42, login: 'alice-gh' }, installation_ids: [id] });
      expect((await connect('alice', `code_${id}`, id)).status).toBe(200);
    }
    expect((await sync({ groups: [] }, 'alice', 1002)).body.code).toBe('operation_not_allowed');
    expect((await sync({ groups: [] }, 'alice', 1003)).body.code).toBe('directory_refused');
    expect((await sync({ groups: ['not a slug'] })).body.code).toBe('invalid_directory');
    expect((await sync({ groups: ['nope'] })).body.code).toBe('unknown_group');
    expect((await shown()).body).toMatchObject({ installation_id: '1001', status: 'off' });
    // Bob has not connected the installation; once he has, Alice's running sync is hers.
    expect((await shown('bob')).status).toBe(404);
    expect((await sync()).status).toBe(200);
    expect((await connect('bob', 'code_bob')).status).toBe(200);
    expect((await sync({ groups: [] }, 'bob')).body.code).toBe('directory_in_use');
    expect((await shown('bob')).body.status).toBe('off');
    env.PROVIDER_FLAGS = JSON.stringify({ github_app: true, github_directory: false });
    expect((await sync()).status).toBe(503);
  });

  it('stops when its keeper disconnects the installation, and may then be taken over', async () => {
    expect((await connect('bob', 'code_bob')).status).toBe(200);
    await sync();
    await drain();
    expect((await call(env, 'DELETE', '/api/v1/github/installations/1001', { auth: 'alice' })).status).toBe(200);
    t += DAY;
    await drain();
    const stopped = await call(env, 'GET', '/api/v1/github/directory/1001', { auth: 'bob' });
    expect(stopped.body.status).toBe('off');
    expect((await sync({ groups: [] }, 'bob')).status).toBe(200);
    expect((await call(env, 'DELETE', '/api/v1/github/directory/1001', { auth: 'bob' })).body).toMatchObject({ stopped: true, installation_id: '1001' });
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';

// todo/group_gate.md §3 (G1): rosters are where membership facts land; linked accounts get their
// records from them, including facts learned before the identity was linked.

let env;
beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
const { asker } = gateHelpers(() => env);
const GH = { provider: 'github', subject: '583231', display: { login: 'octocat' } };
const fact = body => call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: GH, provider: 'github', org: '9919', member: true, ...body } });
const memberships = who => call(env, 'GET', '/api/v1/memberships', { auth: who }).then(r => r.body.items);

describe('rosters (G1)', () => {
  it('keeps facts about identities nobody has linked, and seeds the account that links one later', async () => {
    expect((await fact({})).body).toMatchObject({ linked: false, roster: { was: false, is: true } });
    await fact({ group: '4242', role: 'admin' });
    const { ask } = await asker([{ actions: ['hashbin:content:write'], require: { github: { org_id: '9919', team_id: '4242', role: 'admin' } } }]);
    expect((await ask('hashbin:content:write')).allow).toBe(false);
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH });
    expect((await memberships('alice')).map(m => [m.org, m.group ?? null, m.role ?? null])).toEqual(expect.arrayContaining([['9919', null, null], ['9919', '4242', 'admin']]));
    expect((await ask('hashbin:content:write')).allow).toBe(true);
  });

  it('a role change replaces the record under the old role', async () => {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: GH });
    await fact({ group: '4242', role: 'admin' });
    await fact({ group: '4242' });
    const team = (await memberships('alice')).filter(m => m.group === '4242');
    expect(team).toHaveLength(1);
    expect(team[0].role).toBeUndefined();
  });

  it('a fact about an identity that left every group of the org is forgotten for later links', async () => {
    await fact({});
    await fact({ member: false });
    await call(env, 'POST', '/api/v1/dev/identities', { auth: 'bob', body: GH });
    expect(await memberships('bob')).toEqual([]);
  });

  it('checks the identity belongs where the fact says', async () => {
    const entraUser = { provider: 'microsoft', instance: '11111111-2222-3333-4444-555555555555', subject: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' };
    const other = await call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: entraUser, provider: 'entra', org: '99999999-2222-3333-4444-555555555555', member: true } });
    expect(other.body.code).toBe('invalid_membership');
    const own = await call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: entraUser, provider: 'entra', org: entraUser.instance, group: 'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee', member: true } });
    expect(own.status).toBe(200);
    expect((await call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: GH, provider: 'google', org: 'C01abc234', member: true } })).body.code).toBe('invalid_membership');
  });
});

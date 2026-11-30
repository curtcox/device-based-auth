import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, settle } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { GROUP_INVITE_LIMITS } from './durable-objects/account/group-invites.js';

// todo/group_gate.md §4.1–§4.2 (G3): a request naming a group gate invites the group's members
// who have DBA accounts, each through their own account, with limits, mute and off.

let env;
const PEOPLE = { alice: '583231', bob: '777001', carol: '777002', dave: '777003' };
const identity = who => ({ provider: 'github', subject: PEOPLE[who], display: { login: `${who}-gh` } });
// Check identifiers as values: opaque ids and millisecond timestamps can contain the same digits.
function expectNoPrivateIdentifiers(value, blocked, forbiddenKeys = []) {
  if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      expect(forbiddenKeys).not.toContain(key);
      expectNoPrivateIdentifiers(item, blocked, forbiddenKeys);
    }
  } else {
    expect(blocked).not.toContain(value);
  }
}
const fact = (who, body = {}) => call(env, 'POST', '/api/v1/dev/roster', { auth: 'operator', body: { identity: identity(who), provider: 'github', org: '9919', member: true, ...body } });
const invites = who => call(env, 'GET', '/api/v1/group-invites', { auth: who }).then(r => r.body);
const { asker } = gateHelpers(() => env);

beforeEach(async () => {
  env = await testEnv();
  for (const who of ['alice', 'bob', 'carol', 'dave', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
  for (const who of Object.keys(PEOPLE)) {
    await call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: identity(who) });
    await fact(who); await fact(who, { group: '4242' });
  }
});

async function teamGate(body = {}) {
  const created = await call(env, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'group', label: 'Release team', provider: 'github', org: '9919', group: '4242', n: 2, ...body } });
  expect(created.status, JSON.stringify(created.body)).toBe(200);
  const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [created.body.id], timeout_s: 300 }] } }]);
  return { gate: created.body.id, ask: async resource => { const r = await ask('hashbin:content:delete', resource); await settle(env); return r; } };
}
const delivery = async () => (await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body.items.map(r => r.entries[0].gates[0].delivery);

describe('group invites (G3)', () => {
  it('invites every other member, each through their own account, and shows them who asks', async () => {
    const { ask } = await teamGate();
    expect(await ask()).toMatchObject({ allow: false, code: 'gate_pending' });
    for (const who of ['bob', 'carol', 'dave']) {
      const { items, enabled } = await invites(who);
      expect(enabled).toBe(true);
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ asker: { provider: 'github', subject: PEOPLE.alice, display: { login: 'alice-gh' } }, label: 'Release team', n: 2, action: 'hashbin:content:delete', audience: 'hashbin.org', purpose: 'authorize' });
      expectNoPrivateIdentifiers(items[0], ['alice', ...['bob', 'carol', 'dave'].flatMap(name => [PEOPLE[name], Number(PEOPLE[name])])], ['from_account']);
    }
    // exclude_owner: alice is in the team but not asked.
    expect((await invites('alice')).items).toEqual([]);
    expect(await delivery()).toEqual(['sent']);
    // A sees nothing of who was invited.
    expectNoPrivateIdentifiers((await call(env, 'GET', '/api/v1/gate-requests', { auth: 'alice' })).body, ['bob', 'carol', 'dave'].flatMap(name => [name, `${name}-gh`, PEOPLE[name], Number(PEOPLE[name])]));
  });

  it('asks only live, linked members, and fails delivery when there are none', async () => {
    await fact('carol', { group: '4242', member: false });
    await call(env, 'DELETE', `/api/v1/identities/${(await call(env, 'GET', '/api/v1/identities', { auth: 'dave' })).body.items[0].id}`, { auth: 'dave' });
    const { ask } = await teamGate();
    await ask();
    expect((await invites('bob')).items).toHaveLength(1);
    expect((await invites('carol')).items).toEqual([]);
    expect((await invites('dave')).items).toEqual([]);
    await fact('bob', { group: '4242', member: false });
    await ask('other');
    expect((await delivery()).sort()).toEqual(['failed', 'sent']);
  });

  it('stops inviting once the asker has left the organisation', async () => {
    const { ask } = await teamGate();
    await fact('alice', { member: false });
    await ask();
    expect((await invites('bob')).items).toEqual([]);
    expect(await delivery()).toEqual(['failed']);
  });

  it('a member can mute an asker, or turn invites off', async () => {
    const { ask } = await teamGate();
    await ask('one');
    const [first] = (await invites('bob')).items;
    const muted = await call(env, 'POST', `/api/v1/group-invites/${first.id}/mute`, { auth: 'bob' });
    expect(muted.body).toMatchObject({ asker: { subject: PEOPLE.alice } });
    expect((await invites('bob'))).toMatchObject({ items: [], muted: [{ id: muted.body.id }] });
    await ask('two');
    expect((await invites('bob')).items).toEqual([]);
    expect((await invites('carol')).items).toHaveLength(2);
    expect((await call(env, 'DELETE', `/api/v1/group-invites/mutes/${muted.body.id}`, { auth: 'bob' })).body.unmuted).toBe(true);
    await ask('three');
    expect((await invites('bob')).items).toHaveLength(1);

    expect((await call(env, 'POST', '/api/v1/group-invites/settings', { auth: 'carol', body: { enabled: false } })).body.enabled).toBe(false);
    expect(await invites('carol')).toMatchObject({ items: [], enabled: false });
    await ask('four');
    expect((await invites('carol')).items).toEqual([]);
    expect((await call(env, 'POST', '/api/v1/group-invites/settings', { auth: 'carol', body: { enabled: 'no' } })).status).toBe(400);
    // Only the signed-in owner manages invites.
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'bob', body: { name: 'k', scopes: ['authorize'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/group-invites', { auth: `ApiKey ${key}` })).status).toBe(403);
  });

  it('limits how many invites one account sends one member each hour', async () => {
    const first = await teamGate();
    const second = await teamGate({ label: 'Release team 2' });
    for (let i = 0; i < 6; i++) { await first.ask(`a${i}`); await second.ask(`b${i}`); }
    expect((await invites('bob')).items).toHaveLength(GROUP_INVITE_LIMITS.perHourFromOne);
  });

  it('cannot guard the dashboard sign-in', async () => {
    const { gate } = await teamGate();
    const put = await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { dashboard: [{ any: [gate], timeout_s: 120, on_timeout: 'allow' }] } });
    expect(put.body.code).toBe('invalid_gates');
    expect((await call(env, 'PUT', '/api/v1/settings/sign-in-gates', { auth: 'alice', body: { audiences: { 'cronly.org': [{ any: [gate], timeout_s: 120 }] } } })).status).toBe(200);
  });
});

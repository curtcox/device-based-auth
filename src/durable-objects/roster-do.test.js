import { describe, it, expect } from 'vitest';
import { RosterDO, ROSTER_LIMITS } from './roster-do.js';
import { MemoryStorage } from '../../test-utils/storage.js';

// todo/group_gate.md §3 (G1): one organisation's roster, its counters and bounds.
const make = () => new RosterDO({ storage: new MemoryStorage() }, {});
const ask = async (roster, args) => (await roster.fetch(new Request('http://roster/', { method: 'POST', body: JSON.stringify(args) }))).json();
const fact = (identity, group = '', extra = {}) => ({ op: 'roster-set', identity, group, member: true, ttl_s: 3600, source: 'dev', now: 1000, ...extra });

describe('RosterDO', () => {
  it('tracks first and last rows per identity, live members per group, and expiry', async () => {
    const r = make();
    expect(await ask(r, fact('github|github.com|1'))).toEqual({ was: false, is: true, first: true, last: false });
    expect(await ask(r, fact('github|github.com|1', '42'))).toEqual({ was: false, is: true, first: false, last: false });
    expect(await ask(r, fact('github|github.com|1', '42', { role: 'admin' }))).toMatchObject({ was: true, first: false });
    await ask(r, fact('github|github.com|2', '42', { ttl_s: 60 }));
    expect(await ask(r, { op: 'roster-members', group: '42', now: 2000 })).toEqual({ members: [{ identity: 'github|github.com|1', role: 'admin' }, { identity: 'github|github.com|2' }], count: 2 });
    // Identity 2's fact expires: no longer listed, no longer a member.
    expect((await ask(r, { op: 'roster-members', group: '42', now: 62000 })).members).toEqual([{ identity: 'github|github.com|1', role: 'admin' }]);
    expect(await ask(r, { op: 'roster-member', group: '42', identity: 'github|github.com|2', now: 62000 })).toEqual({ member: false });
    expect((await ask(r, { op: 'roster-identity', identity: 'github|github.com|1', now: 2000 })).facts.map(f => f.group)).toEqual(['', '42']);
    expect(await ask(r, fact('github|github.com|1', '', { member: false }))).toEqual({ was: true, is: false, first: false, last: false });
    expect(await ask(r, fact('github|github.com|1', '42', { member: false }))).toEqual({ was: true, is: false, first: false, last: true });
    expect(await ask(r, fact('github|github.com|1', '42', { member: false }))).toEqual({ was: false, is: false, first: false, last: false });
  });

  it('keeps its counters right as rows come and go, so the bounds hold', async () => {
    const storage = new MemoryStorage(); const r = new RosterDO({ storage }, {});
    for (const id of ['a', 'b', 'c']) await ask(r, fact(id, 'g1'));
    await ask(r, fact('a', 'g2'));
    expect([await storage.get('identities'), await storage.get('groups')]).toEqual([3, 2]);
    await ask(r, fact('a', 'g2', { member: false }));
    await ask(r, fact('b', 'g1', { member: false }));
    expect([await storage.get('identities'), await storage.get('groups'), await storage.get('g:g1')]).toEqual([2, 1, 2]);
    await storage.put('identities', ROSTER_LIMITS.identities);
    expect((await ask(r, fact('z', 'g1'))).code).toBe('roster_full');
    // An identity already present is not a new one.
    expect((await ask(r, fact('a', 'g3'))).is).toBe(true);
  });
});

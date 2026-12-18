import { describe, it, expect, beforeEach } from 'vitest';
import { createAreaListResolver, createHoursListResolver, grantNamedLists, AREA_LIST_TYP, HOURS_LIST_TYP } from './named-lists.js';
import { ADDRESS_LIST_TYP } from './address-lists.js';
import { generateKeyPair, exportPublicJwk, signJws } from './jose.js';
import { evaluateGrants } from './grants.js';

// Named area and hours lists (spec/lists.md §2): fetched, checked and cached as address lists are,
// each with its own typ and body.

const ISSUER = 'https://devicebasedauth.org';
const AREA = 'arl_OFFICES001'; const HOURS = 'hrl_OPENING01';
const AREA_URI = `https://status.devicebasedauth.org/v1/areas/${AREA}`;
const HOURS_URI = `https://status.devicebasedauth.org/v1/hours/${HOURS}`;
const CIRCLE = { lat: 38.627, lon: -90.199, radius_m: 50000 };

let key; let jwks; let now; let served; let fetches;
beforeEach(async () => {
  const pair = await generateKeyPair(true);
  key = { kid: 'k1', key: pair.privateKey };
  jwks = { keys: [{ ...(await exportPublicJwk(pair.publicKey)), kid: 'k1' }] };
  now = 1_800_000_000; served = {}; fetches = 0;
});

const sign = (typ, id, uri, claims) => signJws({ typ, kid: 'k1' }, { iss: ISSUER, sub: uri, id, iat: now, exp: now + 86400, ...claims }, key.key);
const options = () => ({
  issuer: ISSUER, now: () => now, jwks: async () => jwks,
  fetch: async uri => { fetches++; return served[uri] ? { ok: true, text: async () => served[uri] } : { ok: false, status: 404 }; }
});

describe('named list resolvers', () => {
  it('fetch, verify and cache an area list, and keep only its body', async () => {
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 2, areas: [CIRCLE], note: 'ignored' });
    const r = createAreaListResolver(options());
    expect(await r.resolveAll([{ id: AREA, uri: AREA_URI }])).toEqual({ [AREA]: { areas: [CIRCLE], ver: 2 } });
    now += 30; await r.resolveAll([{ id: AREA, uri: AREA_URI }]);
    expect(fetches).toBe(1);
  });

  it('fetch an hours list', async () => {
    const windows = [{ days: ['mon'], from: '08:00', to: '18:00' }];
    served[HOURS_URI] = await sign(HOURS_LIST_TYP, HOURS, HOURS_URI, { ver: 1, tz: 'America/Chicago', windows });
    expect(await createHoursListResolver(options()).resolveAll([{ id: HOURS, uri: HOURS_URI }])).toEqual({ [HOURS]: { tz: 'America/Chicago', windows, ver: 1 } });
  });

  it('refuse another kind of list, an invalid body, and another id', async () => {
    const ref = [{ id: AREA, uri: AREA_URI }];
    served[AREA_URI] = await sign(ADDRESS_LIST_TYP, AREA, AREA_URI, { ver: 1, areas: [CIRCLE] });
    expect(await createAreaListResolver(options()).resolveAll(ref)).toEqual({ [AREA]: 'unavailable' });
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 1, areas: [{ ...CIRCLE, radius_m: 1 }] });
    expect(await createAreaListResolver(options()).resolveAll(ref)).toEqual({ [AREA]: 'unavailable' });
    served[AREA_URI] = await sign(AREA_LIST_TYP, 'arl_SOMEONEELSE', AREA_URI, { ver: 1, areas: [CIRCLE] });
    expect(await createAreaListResolver(options()).resolveAll(ref)).toEqual({ [AREA]: 'unavailable' });
    served[HOURS_URI] = await sign(HOURS_LIST_TYP, HOURS, HOURS_URI, { ver: 1, tz: 'Nowhere/Land', windows: [{ from: '08:00', to: '09:00' }] });
    expect(await createHoursListResolver(options()).resolveAll([{ id: HOURS, uri: HOURS_URI }])).toEqual({ [HOURS]: 'unavailable' });
  });

  it('a tombstone replaces the list and matches nothing; an older ver never comes back', async () => {
    const ref = [{ id: AREA, uri: AREA_URI }];
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 3, areas: [CIRCLE] });
    const r = createAreaListResolver(options());
    await r.resolveAll(ref);
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 2, areas: [{ ...CIRCLE, radius_m: 20000000 }] });
    now += 61;
    expect((await r.resolveAll(ref))[AREA].areas).toEqual([CIRCLE]);
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 4, deleted: true, areas: [] });
    now += 61;
    expect(await r.resolveAll(ref)).toEqual({ [AREA]: 'unavailable' });
  });

  it('grantNamedLists finds each list once, by kind', () => {
    const grants = [{ actions: ['a:b'], where: { source: 'network', lists: [{ id: AREA, uri: AREA_URI }] }, when: { lists: [{ id: HOURS, uri: HOURS_URI }] } }, { actions: ['a:c'], where: { source: 'device', lists: [{ id: AREA, uri: AREA_URI }] } }];
    expect(grantNamedLists(grants, 'area')).toEqual([{ id: AREA, uri: AREA_URI }]);
    expect(grantNamedLists(grants, 'hours')).toEqual([{ id: HOURS, uri: HOURS_URI }]);
  });

  it('what the resolver returns is what the evaluator reads', async () => {
    served[AREA_URI] = await sign(AREA_LIST_TYP, AREA, AREA_URI, { ver: 1, areas: [CIRCLE] });
    const area_lists = await createAreaListResolver(options()).resolveAll([{ id: AREA, uri: AREA_URI }]);
    const grants = [{ actions: ['a:b'], where: { source: 'network', lists: [{ id: AREA, uri: AREA_URI }] } }];
    expect(evaluateGrants(grants, { now, action: 'a:b', location: { network: { lat: 38.7, lon: -90.3 } }, area_lists }).allow).toBe(true);
  });
});

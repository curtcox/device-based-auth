import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, runAlarms, ORIGIN } from '../test-utils/env.js';
import { decodeJws, createProof, AREA_LIST_TYP, HOURS_LIST_TYP } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { asDevice } from '../test-utils/signup.js';
import { verifierFor, requestWith } from '../test-utils/integration.js';

// Named area and hours lists (^named-area-lists, done/named_area_lists.md NL3): the account's
// lists, their signed copies, issuance naming them, and verifiers and online decisions reading them.

const DAY = 86400000;
let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'bob', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const STL = { lat: 38.627, lon: -90.199, radius_m: 5000 };
const BOX = { polygon: [{ lat: 41.8, lon: -87.7 }, { lat: 41.8, lon: -87.5 }, { lat: 42, lon: -87.5 }, { lat: 42, lon: -87.7 }] };
const published = (dir, id) => env.STATUS_BUCKET.objects.get(`v1/${dir}/${id}`)?.value;
const issue = (device, grants) => call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, aud: ['hashbin.org'], grants } });
const ref = l => ({ id: l.id, uri: l.uri });

describe('named lists', () => {
  it('creates, publishes, reads, replaces and deletes an area list', async () => {
    const made = await call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body: { name: 'Offices', areas: [STL, BOX] } });
    expect(made.status).toBe(200);
    expect(made.body.id).toMatch(/^arl_[A-Z0-9]{26}$/);
    expect(made.body).toMatchObject({ kind: 'area', name: 'Offices', ver: 1, uri: `${ORIGIN}/status/v1/areas/${made.body.id}` });
    expect(made.body.cost_microdollars).toBe(price('address_list') + 395 * price('address_list_day'));
    const jwt = published('areas', made.body.id);
    expect(decodeJws(jwt).header.typ).toBe(AREA_LIST_TYP);
    expect(decodeJws(jwt).payload).toMatchObject({ id: made.body.id, sub: made.body.uri, ver: 1, areas: [STL, BOX] });
    expect((await call(env, 'GET', `/status/v1/areas/${made.body.id}`)).status).toBe(200);
    expect((await call(env, 'GET', `/status/v1/hours/${made.body.id}`)).status).toBe(404);
    expect((await call(env, 'GET', `/api/v1/area-lists/${made.body.id}`, { auth: 'alice' })).body).toMatchObject({ areas: [STL, BOX], used_by: [] });
    expect((await call(env, 'GET', `/api/v1/area-lists/${made.body.id}`, { auth: 'bob' })).status).toBe(404);
    expect((await call(env, 'GET', `/api/v1/hours-lists/${made.body.id}`, { auth: 'alice' })).status).toBe(404);
    expect((await call(env, 'GET', '/api/v1/area-lists', { auth: 'alice' })).body.items.map(l => l.id)).toEqual([made.body.id]);
    expect((await call(env, 'GET', '/api/v1/hours-lists', { auth: 'alice' })).body.items).toEqual([]);

    t += DAY;
    const replaced = await call(env, 'PUT', `/api/v1/area-lists/${made.body.id}`, { auth: 'alice', body: { areas: [BOX] } });
    expect(replaced.body).toMatchObject({ ver: 2, name: 'Offices', cost_microdollars: price('address_list') + price('address_list_day') });
    expect(decodeJws(published('areas', made.body.id)).payload).toMatchObject({ ver: 2, areas: [BOX] });

    expect((await call(env, 'DELETE', `/api/v1/area-lists/${made.body.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    t += 61000; await runAlarms(env);
    expect(decodeJws(published('areas', made.body.id)).payload).toMatchObject({ ver: 3, deleted: true, areas: [] });
    t += 3 * DAY; await runAlarms(env);
    expect(published('areas', made.body.id)).toBeUndefined();
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.map(e => e.type);
    expect(audit).toEqual(expect.arrayContaining(['area_list.created', 'area_list.replaced', 'area_list.deleted']));
  });

  it('refuses bad bodies, and quotes a dry run without charging', async () => {
    for (const body of [{ name: 'x', areas: [] }, { name: 'x', areas: [{ lat: 91, lon: 0, radius_m: 1 }] }, { areas: [STL] }, { name: 'x', areas: [STL], extra: 1 }])
      expect((await call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body })).body.code).toBe('invalid_area_list');
    for (const body of [{ name: 'x', tz: 'Mars/Olympus', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }] }, { name: 'x', tz: 'UTC', windows: [] }])
      expect((await call(env, 'POST', '/api/v1/hours-lists', { auth: 'alice', body })).body.code).toBe('invalid_hours_list');
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const quote = await call(env, 'POST', '/api/v1/area-lists?dry_run=1', { auth: 'alice', body: { name: 'x', areas: [STL] } });
    expect(quote.body).toMatchObject({ dry_run: true, price_microdollars: price('address_list') + 395 * price('address_list_day') });
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('issues grants naming lists; verifiers follow the published lists offline', async () => {
    const areas = (await call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body: { name: 'Offices', areas: [STL] } })).body;
    const hours = (await call(env, 'POST', '/api/v1/hours-lists', { auth: 'alice', body: { name: 'Always', tz: 'UTC', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], from: '00:00', to: '24:00' }] } })).body;
    const device = await newDevice();
    const grants = [{ actions: ['hashbin:content:write'], where: { source: 'network', lists: [ref(areas)] }, when: { lists: [ref(hours)] } }];
    const issued = await issue(device, grants);
    expect(issued.status).toBe(200);
    expect(decodeJws(issued.body.credential).payload).toMatchObject({ ver: 2, grants });
    expect((await call(env, 'GET', `/api/v1/area-lists/${areas.id}`, { auth: 'alice' })).body.used_by.map(u => u.cid)).toEqual([issued.body.cid]);

    const verifier = verifierFor(env);
    const at = async (lat, lon) => verifier.verifyRequest(await requestWith(device, issued.body.credential), { action: 'hashbin:content:write', location: { network: { lat, lon } } });
    expect(await at(38.63, -90.2)).toMatchObject({ allow: true });
    expect(await at(41.9, -87.6)).toMatchObject({ allow: false, reasons: [['outside_location:network']] });

    // A list from another account, a wrong URI and an unknown list are refused at issuance.
    const bobs = (await call(env, 'POST', '/api/v1/area-lists', { auth: 'bob', body: { name: 'Elsewhere', areas: [BOX] } })).body;
    expect((await issue(device, [{ actions: ['hashbin:content:write'], where: { source: 'network', lists: [ref(bobs)] } }])).body.code).toBe('unknown_area_list');
    expect((await issue(device, [{ actions: ['hashbin:content:write'], when: { lists: [{ id: areas.id.replace('arl', 'hrl'), uri: hours.uri.replace(hours.id, areas.id.replace('arl', 'hrl')) }] } }])).body.code).toBe('unknown_hours_list');
    expect((await issue(device, [{ actions: ['hashbin:content:write'], where: { source: 'network', lists: [{ id: areas.id, uri: `https://example.com/v1/areas/${areas.id}` }] } }])).body.code).toBe('invalid_grants');
    // Hours lists are not area lists.
    expect((await issue(device, [{ actions: ['hashbin:content:write'], where: { source: 'network', lists: [{ id: hours.id, uri: hours.uri }] } }])).body.code).toBe('invalid_grants');

    // Deleted: after the tombstone and the verifier's cache, the grant matches nowhere.
    await call(env, 'DELETE', `/api/v1/area-lists/${areas.id}`, { auth: 'alice' });
    t += 61000; await runAlarms(env);
    const later = verifierFor(env);
    expect(await (async () => later.verifyRequest(await requestWith(device, issued.body.credential), { action: 'hashbin:content:write', location: { network: { lat: 38.63, lon: -90.2 } } }))()).toMatchObject({ allow: false });
  });

  it('online decisions read the published lists', async () => {
    const now = new Date(t);
    const day = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][now.getUTCDay()];
    const hours = (await call(env, 'POST', '/api/v1/hours-lists', { auth: 'alice', body: { name: 'Today', tz: 'UTC', windows: [{ days: [day], from: '00:00', to: '24:00' }] } })).body;
    const areas = (await call(env, 'POST', '/api/v1/area-lists', { auth: 'alice', body: { name: 'Chicago', areas: [BOX] } })).body;
    const device = await newDevice();
    const { credential } = (await issue(device, [{ actions: ['hashbin:content:write'], where: { source: 'network', lists: [ref(areas)] }, when: { lists: [ref(hours)] } }])).body;
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { name: 'v', scopes: ['authorize'] } })).body.secret;
    const url = 'https://hashbin.org/api/content';
    const ask = async (lat, lon) => (await call(env, 'POST', '/api/v1/authorize', { auth: `ApiKey ${key}`, body: { credential, proof: await createProof({ privateKey: device.privateKey, publicJwk: device.publicJwk, method: 'POST', url, credential }), request: { method: 'POST', url }, audience: 'hashbin.org', action: 'hashbin:content:write', context: { network: { lat, lon } } } })).body;
    const allowed = await ask(41.9, -87.6);
    expect(allowed).toMatchObject({ allow: true });
    const denied = await ask(38.63, -90.2);
    expect(denied.allow).toBe(false);
    expect(denied.per_grant_reasons[0]).toContain('outside_location:network');
  });

  it('lets an older sign-in narrow a list but not widen or delete it', async () => {
    const phone = await newDevice();
    const codes = (await call(env, 'POST', '/api/v1/settings/recovery-codes', { auth: 'alice' })).body.codes;
    const recovered = await call(env, 'POST', '/api/v1/recover', { body: { account: 'alice', code: codes[0], request: await phone.enrollRequest({ device: { name: 'Only phone', kind: 'browser' } }) } });
    const as = asDevice(env, phone, recovered.body.credential);
    const windows = [{ days: ['mon'], from: '09:00', to: '17:00' }, { days: ['sat'], from: '10:00', to: '14:00' }];
    const made = (await as('POST', '/api/v1/hours-lists', { body: { name: 'Opening', tz: 'America/Chicago', windows } })).body;
    expect(made.id).toMatch(/^hrl_/);
    t += 11 * 60000;
    expect((await as('PUT', `/api/v1/hours-lists/${made.id}`, { body: { tz: 'America/Chicago', windows: [...windows, { days: ['sun'], from: '10:00', to: '14:00' }] } })).body.code).toBe('reverification_required');
    expect((await as('PUT', `/api/v1/hours-lists/${made.id}`, { body: { tz: 'UTC', windows } })).body.code).toBe('reverification_required');
    expect((await as('DELETE', `/api/v1/hours-lists/${made.id}`)).body.code).toBe('reverification_required');
    const narrowed = await as('PUT', `/api/v1/hours-lists/${made.id}`, { body: { tz: 'America/Chicago', windows: [windows[0]] } });
    expect(narrowed.body).toMatchObject({ ver: 2 });
    expect(decodeJws(published('hours', made.id)).header.typ).toBe(HOURS_LIST_TYP);
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.find(e => e.type === 'hours_list.replaced');
    expect(audit.detail ?? audit).toMatchObject({ narrowing: true });
  });
});

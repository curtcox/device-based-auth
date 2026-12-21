// Replacing and deleting named lists by the owner's approval (todo/owner_requests.md, ^list-change-requests).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice, setFunds } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { rpc } from './utils/rpc.js';

const PATH = '/api/v1/change-requests';
const OFFICE = { lat: 38.627, lon: -90.199, radius_m: 500 };
const YARD = { lat: 41.88, lon: -87.63, radius_m: 300 };
const BOX = { polygon: [{ lat: 41.8, lon: -87.7 }, { lat: 41.8, lon: -87.5 }, { lat: 42, lon: -87.5 }, { lat: 42, lon: -87.7 }] };
const realNow = Date.now; let t; let env;
beforeEach(async () => { t = Date.UTC(2026, 11, 21, 12); Date.now = () => t; env = await testEnv(); await setFunds(env, 'alice', 5_000_000); });
afterEach(() => { Date.now = realNow; });

const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
async function deviceWith(actions, extra = {}) {
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions, ...extra }], name: 'CI job' })).approve.body.credential;
  const as = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path.split('?')[0], credential), body });
  const tool = async (name, args) => {
    const { body } = await as('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(body.result.content[0].text);
  };
  return { as, tool };
}
const writer = () => deviceWith(['dba:networks:write', 'dba:networks:read']);
const make = async (path, body) => (await owner('POST', `/api/v1/${path}`, body)).body;
const areas = (entries = [OFFICE]) => make('area-lists', { name: 'Offices', areas: entries });
const ask = (as, kind, params) => as('POST', PATH, { kind, params });
const approve = ({ id, digest }) => owner('POST', `${PATH}/${id}/approve`, { digest });
const read = async (path, id) => (await owner('GET', `/api/v1/${path}/${id}`)).body;

describe('replacing a list by approval', () => {
  it('says what is added and removed, and changes it only once approved', async () => {
    const list = await areas(); const { as } = await writer();
    const direct = await as('PUT', `/api/v1/area-lists/${list.id}`, { areas: [YARD] });
    expect(direct).toMatchObject({ status: 403, body: { code: 'reverification_required', change_request: { kind: 'list_replace' } } });
    const asked = await ask(as, 'list_replace', { list: list.id, name: 'Sites', areas: [YARD, BOX] });
    expect(asked).toMatchObject({ status: 200, body: { status: 'pending', params: { list: list.id, ver: 1, name: 'Sites', areas: [YARD, BOX] } } });
    const { summary } = asked.body;
    expect(summary).toContain('“Offices”'); expect(summary).toContain('rename it “Sites”');
    expect(summary).toContain('add 2 areas: a shape of 4 corners between 41.8,-87.7 and 42,-87.5');
    expect(summary).toContain('https://www.openstreetmap.org/?mlat=41.88&mlon=-87.63');
    expect(summary).toContain('remove 1 area: within 500 m of 38.627,-90.199');
    expect(summary).toContain('no live credential names it');
    expect(await read('area-lists', list.id)).toMatchObject({ ver: 1, areas: [OFFICE] });
    expect((await approve(asked.body)).body).toMatchObject({ status: 'applied', result: { list: list.id, ver: 2, cost_microdollars: price('address_list') } });
    expect(await read('area-lists', list.id)).toMatchObject({ ver: 2, name: 'Sites', areas: [YARD, BOX] });
  });

  it('names the credentials it reaches, the hours that move, and the widest ranges first', async () => {
    const { as } = await writer();
    const hours = await make('hours-lists', { name: 'Opening', tz: 'America/Chicago', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }] });
    const phone = await newDevice();
    expect((await owner('POST', '/api/v1/credentials', { public_jwk: phone.publicJwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], when: { lists: [{ id: hours.id, uri: hours.uri }] } }] })).status).toBe(200);
    const later = await ask(as, 'list_replace', { list: hours.id, tz: 'UTC', windows: [{ days: ['mon'], from: '09:00', to: '17:00' }, { from: '22:00', to: '06:00' }] });
    expect(later.body.summary).toContain('move its hours from America/Chicago to UTC; add 1 window: daily 22:00-06:00');
    expect(later.body.summary).toContain('1 credential for hashbin.org names it');

    const office = await make('address-lists', { name: 'Office', cidrs: ['192.0.2.0/24'] });
    const cidrs = [...Array.from({ length: 12 }, (_, i) => `198.51.100.${i}/32`), '192.0.2.0/24', '0.0.0.0/0'];
    const wide = await ask(as, 'list_replace', { list: office.id, cidrs });
    expect(wide.body.summary).toMatch(/add 13 ranges: 0\.0\.0\.0\/0, .* and 5 more/);
    expect(wide.body.params.cidrs).toHaveLength(14);
    expect((await approve(wide.body)).body.status).toBe('applied');
    expect((await read('address-lists', office.id)).count).toBe(14);
  });

  it('leaves a list changed in between alone', async () => {
    const list = await areas(); const { as } = await writer();
    const replace = (await ask(as, 'list_replace', { list: list.id, areas: [YARD] })).body;
    const remove = (await ask(as, 'list_delete', { list: list.id })).body;
    await owner('PUT', `/api/v1/area-lists/${list.id}`, { areas: [BOX] });
    for (const change of [replace, remove]) expect((await approve(change)).body).toMatchObject({ status: 'failed', error: { code: 'change_outdated' } });
    expect(await read('area-lists', list.id)).toMatchObject({ ver: 2, areas: [BOX] });
  });

  it('does not make or charge a change twice when an attempt stops part way', async () => {
    for (const [path, body, next] of [['area-lists', { areas: [OFFICE] }, { areas: [YARD] }], ['address-lists', { cidrs: ['192.0.2.0/24'] }, { cidrs: ['198.51.100.0/24'] }]]) {
      const list = await make(path, { name: 'One', ...body });
      const kind = path.split('-')[0]; const named = kind === 'area';
      const approved = { ver: 1, change: `chg_${kind}` };
      const replace = () => rpc(env.ACCOUNTS, 'alice', named ? 'replace-named-list' : 'replace-address-list', { id: list.id, kind, input: named ? { body: next } : next, approved });
      expect((await replace()).cost_microdollars).toBe(price('address_list'));
      expect(await replace()).toMatchObject({ ver: 2, cost_microdollars: 0 });
      const gone = { ver: 2, change: `chg_${kind}_gone` };
      const remove = () => rpc(env.ACCOUNTS, 'alice', named ? 'delete-named-list' : 'delete-address-list', { id: list.id, kind, approved: gone });
      await remove();
      expect(await remove()).toMatchObject({ id: list.id, deleted: true });
    }
  });

  it('is refused when nothing would change, only entries go, or the list is no such list', async () => {
    const list = await areas([OFFICE, YARD]); const { as } = await writer();
    const code = async (kind, params) => (await ask(as, kind, params)).body.code;
    expect(await code('list_replace', { list: list.id, areas: [YARD, OFFICE] })).toBe('already_done');
    expect(await code('list_replace', { list: list.id, areas: [YARD] })).toBe('change_request_not_needed');
    expect((await as('PUT', `/api/v1/area-lists/${list.id}`, { areas: [YARD] })).status).toBe(200);
    expect(await code('list_replace', { list: list.id, areas: [] })).toBe('invalid_area_list');
    expect(await code('list_replace', { list: list.id, ver: 9, areas: [OFFICE] })).toBe('invalid_area_list');
    expect(await code('list_replace', { list: 'role_ABCDEFGHIJKLMNOPQRSTUVWXYZ', members: [] })).toBe('invalid_change');
    const many = Array.from({ length: 1000 }, (_, i) => `198.51.${i >> 8}.${i & 255}/32`);
    const office = await make('address-lists', { name: 'Office', cidrs: ['192.0.2.0/24'] });
    expect(await ask(as, 'list_replace', { list: office.id, cidrs: many.slice(0, 600) })).toMatchObject({ status: 413, body: { code: 'change_too_large' } });
    for (const params of [null, {}, { list: [list.id] }]) expect((await ask(as, 'list_delete', params)).status).toBeLessThan(500);
    expect(await code('list_delete', { list: `arl_${'A'.repeat(26)}` })).toBe('not_found');
  });

  it('does not ask for a change a sign-in rule would refuse', async () => {
    const list = await make('address-lists', { name: 'Office', cidrs: ['0.0.0.0/0', '::/0'] });
    await owner('POST', '/api/v1/settings/recovery-codes', {});
    const set = await owner('PUT', '/api/v1/settings/sign-in-gates', { net: { default: { client: { addresses: { lists: [{ id: list.id, uri: list.uri }] } } } } });
    expect(set.status, JSON.stringify(set.body)).toBe(200);
    const { as } = await writer();
    expect((await ask(as, 'list_replace', { list: list.id, cidrs: ['192.0.2.0/24'] })).body.code).toBe('address_list_in_sign_in_rule');
  });
});

describe('deleting a list by approval', () => {
  it('says what it reaches, and deletes that version', async () => {
    const list = await make('address-lists', { name: 'Office', cidrs: ['192.0.2.0/24'] }); const { as } = await writer();
    expect((await as('DELETE', `/api/v1/address-lists/${list.id}`)).body.change_request.kind).toBe('list_delete');
    const asked = await ask(as, 'list_delete', { list: list.id });
    expect(asked.body.summary).toBe(`Delete the address list “Office” (${list.id}) and its 1 range; no live credential names it`);
    expect((await approve(asked.body)).body).toMatchObject({ status: 'applied', result: { list: list.id, deleted: true } });
    expect((await owner('GET', `/api/v1/address-lists/${list.id}`)).status).toBe(404);
  });
});

describe('a grant that names lists', () => {
  it('reaches those lists and no others', async () => {
    const mine = await areas([OFFICE, YARD]); const other = await areas([OFFICE, YARD]);
    const { as } = await deviceWith(['dba:networks:write', 'dba:networks:read'], { resources: [mine.id] });
    expect((await as('GET', `/api/v1/area-lists/${mine.id}`)).status).toBe(200);
    expect((await as('PUT', `/api/v1/area-lists/${mine.id}`, { areas: [OFFICE] })).status).toBe(200);
    expect((await ask(as, 'list_replace', { list: mine.id, areas: [BOX] })).status).toBe(200);
    expect((await as('GET', `/api/v1/area-lists/${other.id}`)).body.code).toBe('insufficient_scope');
    expect((await ask(as, 'list_replace', { list: other.id, areas: [BOX] })).body.code).toBe('insufficient_scope');
    expect((await ask(as, 'list_replace', { list: [mine.id], areas: [BOX] })).body.code).toBe('insufficient_scope');
    expect((await as('POST', '/api/v1/area-lists', { name: 'New', areas: [BOX] })).body.code).toBe('insufficient_scope');
  });
});

describe('over MCP', () => {
  it('lists, reads, creates, narrows at once, and asks for the rest', async () => {
    const { tool } = await writer();
    const made = await tool('create_named_list', { kind: 'area', name: 'Sites', areas: [OFFICE, YARD] });
    expect(made).toMatchObject({ ver: 1, name: 'Sites' });
    expect((await tool('list_named_lists', { kind: 'area' })).items).toMatchObject([{ id: made.id }]);
    expect(await tool('get_named_list', { kind: 'area', id: made.id })).toMatchObject({ areas: [OFFICE, YARD], used_by: [] });
    expect(await tool('change_named_list', { kind: 'area', id: made.id, areas: [YARD] })).toMatchObject({ outcome: 'changed', ver: 2 });
    const asked = await tool('change_named_list', { kind: 'area', id: made.id, areas: [YARD, BOX] });
    expect(asked).toMatchObject({ outcome: 'asked', status: 'pending', kind: 'list_replace', approve_url: expect.any(String) });
    await approve(asked);
    expect((await read('area-lists', made.id)).areas).toEqual([YARD, BOX]);
    const gone = await tool('delete_named_list', { id: made.id });
    expect(gone).toMatchObject({ status: 'pending', kind: 'list_delete' });
    expect(await tool('change_named_list', { kind: 'area', id: made.id, areas: [] })).toMatchObject({ code: 'invalid_area_list' });
  });

  it('asks even for a key that could widen the list directly', async () => {
    const list = await areas();
    const { secret } = (await owner('POST', '/api/v1/keys', { name: 'Agent', scopes: ['networks:read', 'networks:write'] })).body;
    const { body } = await call(env, 'POST', '/mcp', { headers: { Authorization: `ApiKey ${secret}` }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'change_named_list', arguments: { kind: 'area', id: list.id, areas: [BOX] } } } });
    expect(JSON.parse(body.result.content[0].text)).toMatchObject({ outcome: 'asked', status: 'pending' });
    expect((await read('area-lists', list.id)).ver).toBe(1);
  });
});

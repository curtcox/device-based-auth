import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { areaListsCommand } from './commands/named-lists.js';
import { addressListsCommand } from './commands/address-lists.js';
import { createClient } from './client.js';
import { testEnv, call, worker, setFunds, enroll, newDevice, ORIGIN } from '../../test-utils/env.js';

// `dba area-lists|hours-lists|address-lists set|delete` from a device (^list-change-requests): what
// the owner must approve is asked for and waited on; what only narrows a list is made at once.
let env; let printed; let profile;
const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
beforeEach(async () => {
  printed = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:networks:read', 'dba:networks:write'] }] })).approve.body.credential;
  // Only accountAuth's shape is stubbed: every request is signed by the device as the CLI's are.
  const client = createClient({ origin: ORIGIN, fetch: async (url, init) => {
    const { pathname } = new URL(url);
    return worker.fetch(new Request(url, { ...init, headers: { ...init.headers, ...await device.headers(init.method, pathname, credential) } }), env);
  } });
  vi.stubEnv('DBA_API_KEY', 'signed-by-the-device-instead');
  profile = { client };
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const waiting = async () => (await owner('GET', '/api/v1/change-requests')).body.items;
const areas = async () => (await owner('POST', '/api/v1/area-lists', { name: 'Offices', areas: [{ lat: 1, lon: 2, radius_m: 100 }, { lat: 3, lon: 4, radius_m: 100 }] })).body;

it('makes a narrowing change at once, and waits for the owner on any other', async () => {
  const { id } = await areas();
  expect(await areaListsCommand(profile, { options: { circles: '1,2,100' }, positionals: ['set', id] })).toBe(0);
  expect(await waiting()).toHaveLength(0);
  const asking = areaListsCommand(profile, { options: { circles: '1,2,900', wait: '30' }, positionals: ['set', id] });
  await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
  const [change] = await waiting();
  expect(change).toMatchObject({ kind: 'list_replace', params: { list: id, ver: 2 } });
  await owner('POST', `/api/v1/change-requests/${change.id}/approve`, { digest: change.digest });
  expect(await asking).toBe(0);
  expect(printed.join('')).toContain('applied');
  expect((await owner('GET', `/api/v1/area-lists/${id}`)).body.areas).toEqual([{ lat: 1, lon: 2, radius_m: 900 }]);
}, 15000);

it('delete asks too, and exits 3 while the owner has not answered', async () => {
  const { id } = (await owner('POST', '/api/v1/address-lists', { name: 'Office', cidrs: ['192.0.2.0/24'] })).body;
  expect(await addressListsCommand(profile, { options: { wait: '1' }, positionals: ['delete', id] })).toBe(3);
  expect(await waiting()).toMatchObject([{ kind: 'list_delete', status: 'pending' }]);
});

it('still says how to call it', async () => {
  await expect(areaListsCommand(profile, { options: {}, positionals: ['set', 'arl_x'] })).rejects.toThrow(/Usage/);
  await expect(areaListsCommand(profile, { options: { circles: '1,2,3' }, positionals: ['create'] })).rejects.toThrow(/needs --name/);
});

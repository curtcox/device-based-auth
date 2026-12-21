import { expect, it, vi } from 'vitest';
import { areaListsCommand } from './commands/named-lists.js';
import { addressListsCommand } from './commands/address-lists.js';
import { cliDevice } from '../../test-utils/change-requests.js';

// `dba area-lists|hours-lists|address-lists set|delete` from a device (^list-change-requests): what
// the owner must approve is asked for and waited on; what only narrows a list is made at once.
const cli = cliDevice(['dba:networks:read', 'dba:networks:write']);
const areas = async () => (await cli.owner('POST', '/api/v1/area-lists', { name: 'Offices', areas: [{ lat: 1, lon: 2, radius_m: 100 }, { lat: 3, lon: 4, radius_m: 100 }] })).body;

it('makes a narrowing change at once, and waits for the owner on any other', async () => {
  const { id } = await areas();
  expect(await areaListsCommand(cli.profile, { options: { circles: '1,2,100' }, positionals: ['set', id] })).toBe(0);
  expect(await cli.waiting()).toHaveLength(0);
  const asking = areaListsCommand(cli.profile, { options: { circles: '1,2,900', wait: '30' }, positionals: ['set', id] });
  await vi.waitFor(async () => expect(await cli.waiting()).toHaveLength(1));
  const [change] = await cli.waiting();
  expect(change).toMatchObject({ kind: 'list_replace', params: { list: id, ver: 2 } });
  await cli.approve(change);
  expect(await asking).toBe(0);
  expect(cli.printed()).toContain('applied');
  expect((await cli.owner('GET', `/api/v1/area-lists/${id}`)).body.areas).toEqual([{ lat: 1, lon: 2, radius_m: 900 }]);
}, 15000);

it('delete asks too, and exits 3 while the owner has not answered', async () => {
  const { id } = (await cli.owner('POST', '/api/v1/address-lists', { name: 'Office', cidrs: ['192.0.2.0/24'] })).body;
  expect(await addressListsCommand(cli.profile, { options: { wait: '1' }, positionals: ['delete', id] })).toBe(3);
  expect(await cli.waiting()).toMatchObject([{ kind: 'list_delete', status: 'pending' }]);
});

it('still says how to call it', async () => {
  await expect(areaListsCommand(cli.profile, { options: {}, positionals: ['set', 'arl_x'] })).rejects.toThrow(/Usage/);
  await expect(areaListsCommand(cli.profile, { options: { circles: '1,2,3' }, positionals: ['create'] })).rejects.toThrow(/needs --name/);
});

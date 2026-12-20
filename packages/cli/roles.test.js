import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createClient } from './client.js';
import { newDeviceKey } from './device-key.js';
import { testEnv, call, worker, setFunds, newDevice, ORIGIN } from '../../test-utils/env.js';

// `dba roles` and `dba who-can` (spec/roles.md), against the real API as a device, which may remove
// devices from a role but must ask the owner before adding one.
const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), accountAuth: async () => ({ device: held.device }) }));
const { rolesCommand, whoCanCommand } = await import('./commands/roles.js');
let env; let printed; let profile;
const LAPTOP = `dk_${'L'.repeat(43)}`; const PHONE = `dk_${'P'.repeat(43)}`;
beforeEach(async () => {
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const key = await newDeviceKey();
  const { credential } = (await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: key.publicJwk, aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:roles:read', 'dba:roles:write', 'dba:credentials:read'] }] } })).body;
  held.device = { key, credential };
  profile = { client: createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) }) };
});
afterEach(() => vi.restoreAllMocks());
const run = async (command, positionals, options = {}) => { printed = []; const status = await command(profile, { positionals, options }); return { status, text: printed.join('') }; };
const roles = (positionals, options) => run(rolesCommand, positionals, options);
const changes = async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items;

it('makes a role, asks the owner before adding a device, and removes one at once', async () => {
  expect((await roles(['list'])).text).toContain('dba roles create');
  const role = JSON.parse((await roles(['create'], { name: 'Portal monitors', json: true })).text);
  expect(role).toMatchObject({ name: 'Portal monitors', ver: 1 });
  const name = `role:${role.id}`;
  const adding = roles(['add', name, `device:${LAPTOP}`], { wait: '30' });
  await vi.waitFor(async () => expect(await changes()).toHaveLength(1));
  const [{ id, digest, summary }] = await changes();
  expect(summary).toContain(LAPTOP);
  await call(env, 'POST', `/api/v1/change-requests/${id}/approve`, { auth: 'alice', body: { digest } });
  expect(await adding).toMatchObject({ status: 0, text: expect.stringContaining('applied') });
  expect((await roles(['show', name])).text).toBe(`role:${role.id} "Portal monitors" v2: 1 of 1 device, named by 0 live credentials\n  ${LAPTOP}\n`);
  await expect(roles(['add', name, PHONE], { wait: '30' })).rejects.toMatchObject({ code: 'role_full' });
  expect((await run(whoCanCommand, [], { device: LAPTOP })).text).toBe(`role:${role.id} "Portal monitors", 1 of 1\n  Unnamed device (${LAPTOP})\n`);
  expect((await roles(['remove', name, LAPTOP])).text).toContain('no longer holds');
  expect((await roles(['show', name])).text).toContain('0 of 1 device');
}, 20000);

it('says which devices can do an action', async () => {
  const device = await newDevice();
  await call(env, 'POST', '/api/v1/credentials', { auth: 'alice', body: { public_jwk: device.publicJwk, device: { name: 'Laptop' }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], resources: ['a/*'], limits: { uses: { count: 3, per: 'day' } } }] } });
  expect((await run(whoCanCommand, ['hashbin:content:write'])).text).toMatch(/^hashbin:content:write\n {2}Laptop \(dk_\S{43}\) at hashbin\.org on a\/\*, limited by limits\n$/);
  expect((await run(whoCanCommand, ['hashbin:balance:read'])).text).toContain('No device can do that');
});

it('refuses names and counts that cannot be right', async () => {
  for (const [positionals, options] of [[['create'], {}], [['create'], { name: 'x', max: 'many' }], [['create'], { name: 'x', devices: 'laptop' }], [['add', 'role_AAAAAAAA', 'laptop'], {}], [['show'], {}], [['rename', 'x'], {}]])
    await expect(roles(positionals, options)).rejects.toThrow(/needs|whole number|key id|Usage/);
});

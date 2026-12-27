// @vitest-environment jsdom
// One role's page, against the real Worker: its name and size can change without losing its devices.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown, type } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

const [DOOR, SPARE] = ['a', 'b'].map(letter => `dk_${letter.repeat(43)}`);
let env; let role;
beforeEach(async () => {
  env = await testEnv(); await setFunds(env, 'ann', 5_000_000);
  role = (await call(env, 'POST', '/api/v1/roles', { auth: 'ann', body: { name: 'Doors', members: [DOOR] } })).body;
});
afterEach(closePage);
const read = async () => (await call(env, 'GET', `/api/v1/roles/${role.id}`, { auth: 'ann' })).body;

it('renames a role and makes room for more, keeping a device added meanwhile', async () => {
  await openDashboard(env, 'ann', `#roles/${role.id}`);
  await appears('#role-settings-form');
  await call(env, 'PUT', `/api/v1/roles/${role.id}`, { auth: 'ann', body: { max_members: 2, members: [DOOR, SPARE] } });
  type('#role-settings-form [name=name]', 'Front doors'); type('#role-settings-form [name=max_members]', '3');
  press(named('Save role'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Saved “Front doors”: up to 3 devices.'));
  expect(await read()).toMatchObject({ name: 'Front doors', max_members: 3, members: [DOOR, SPARE] });
  expect(shown('#role').textContent).toBe('Front doors');
});

it('refuses fewer places than devices, and changes nothing', async () => {
  await call(env, 'PUT', `/api/v1/roles/${role.id}`, { auth: 'ann', body: { max_members: 2, members: [DOOR, SPARE] } });
  await openDashboard(env, 'ann', `#roles/${role.id}`);
  await appears('#role-settings-form');
  type('#role-settings-form [name=max_members]', '1');
  press(named('Save role'));
  await vi.waitFor(() => expect(shown('#role-settings-result').textContent).toMatch(/max_members/));
  expect(await read()).toMatchObject({ name: 'Doors', max_members: 2 });
});

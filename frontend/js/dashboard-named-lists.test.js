// @vitest-environment jsdom
// The Places and hours page (^missing-pages), against the real Worker.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown, type } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

let env;
beforeEach(async () => { env = await testEnv(); await setFunds(env, 'ann', 5_000_000); });
afterEach(closePage);

async function open(hash, appearing) {
  const page = await openDashboard(env, 'ann', hash);
  await appears(appearing);
  return page;
}
const read = async path => (await call(env, 'GET', path, { auth: 'ann' })).body;

it('creates a list of places and one of hours', async () => {
  const page = await open('#lists', '#area-list-form');
  type('#area-list-form input[name="name"]', 'Offices');
  type('#area-list-form textarea', '38.627, -90.199, 500');
  press(named('Create area list'));
  await vi.waitFor(() => expect(page.address.hash).toMatch(/^#lists\/arl_/));
  type('#hours-list-form input[name="name"]', 'Opening');
  type('#hours-list-form input[name="tz"]', 'America/Chicago');
  type('#hours-list-form textarea', 'mon-fri 09:00-17:00');
  press(named('Create hours list'));
  await vi.waitFor(() => expect(page.address.hash).toMatch(/^#lists\/hrl_/));
  const [hours] = (await read('/api/v1/hours-lists')).items;
  expect(await read(`/api/v1/hours-lists/${hours.id}`)).toMatchObject({ name: 'Opening', tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '09:00', to: '17:00' }] });
});

it('says what is wrong with a line, and changes, shows and deletes a list', async () => {
  const { body: list } = await call(env, 'POST', '/api/v1/area-lists', { auth: 'ann', body: { name: 'Offices', areas: [{ lat: 38.627, lon: -90.199, radius_m: 500 }] } });
  const page = await open(`#lists/${list.id}`, '#named-list-form');
  expect(shown('#list-areas a').href).toContain('openstreetmap.org');
  expect(shown('#named-list-form textarea').value).toBe('38.627, -90.199, 500');
  type('#named-list-form textarea', 'the office');
  press(named('Save list'));
  await vi.waitFor(() => expect(shown('#named-list-result').textContent).toContain('“the office” is not a circle'));
  type('#named-list-form textarea', '38.627, -90.199, 500\n41.88, -87.63, 300');
  press(named('Save list'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('version 2'));
  expect((await read(`/api/v1/area-lists/${list.id}`)).areas).toHaveLength(2);
  press(named('Delete list'));
  press(await vi.waitFor(() => named('Yes, delete list')));
  await vi.waitFor(() => expect(page.address.hash).toBe('#lists'));
  expect((await read('/api/v1/area-lists')).items).toEqual([]);
});

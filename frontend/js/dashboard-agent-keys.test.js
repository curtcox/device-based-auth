// @vitest-environment jsdom
// Creating an agent key that may register apps: the page asks for the websites, against the real API.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, press, shown, type } from '../../test-utils/page.js';
import { call, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

let env;
beforeEach(async () => { env = await testEnv(); await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'ann', body: { amount_microdollars: 1_000_000 } }); await openDashboard(env, 'ann', '#keys'); await appears('#agent-key-form'); });
afterEach(closePage);

const keys = async () => (await call(env, 'GET', '/api/v1/agent-keys', { auth: 'ann' })).body.items;
const create = () => press('#agent-key-form button[type="submit"]');

it('asks for websites only while the key may register apps, and shows them with the key', async () => {
  const part = shown('#app-websites');
  expect(part.hidden).toBe(true);
  type('input[value="hashbin:apps:register"]', true);
  expect(part.hidden).toBe(false);
  create();
  await vi.waitFor(() => expect(shown('#new-agent-key').textContent).toContain('Name at least one website'));
  type('[name="app-websites"]', 'https://you.github.io/');
  create();
  await vi.waitFor(() => expect(shown('#new-agent-key').textContent).toContain('is shared by everything published there'));
  type('[name="app-websites-shared"]', true);
  create();
  await appears('#agent-key-secret');
  expect(await keys()).toMatchObject([{ app_websites: ['https://you.github.io'], app_websites_shared: true }]);
  expect(document.body.textContent).toContain('(apps on https://you.github.io)');
});

it('sends no websites once the permission is unticked', async () => {
  type('input[value="hashbin:apps:register"]', true);
  type('[name="app-websites"]', 'https://you.example');
  type('input[value="hashbin:apps:register"]', false);
  create();
  await appears('#agent-key-secret');
  expect((await keys())[0]).not.toHaveProperty('app_websites');
});

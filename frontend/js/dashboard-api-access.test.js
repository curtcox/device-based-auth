// @vitest-environment jsdom
// The API keys page offers every scope a key may hold, as the server describes it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown } from '../../test-utils/page.js';
import { call, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';
import { KEY_SCOPES } from '../../src/auth/scopes.js';

let env;
beforeEach(async () => { env = await testEnv(); await openDashboard(env, 'ann', '#keys'); await appears('#key-form'); });
afterEach(closePage);

const boxes = () => [...shown('#key-form').querySelectorAll('input[name="scope"]')];

it('offers each scope once, except those only a device can use', () => {
  expect(boxes().map(b => b.value).sort()).toEqual(KEY_SCOPES.filter(s => !['approvals:answer', 'relay:forward'].includes(s)).sort());
  expect(boxes().filter(b => b.checked).map(b => b.value)).toEqual(['credentials:read']);
});

it('makes a key with a scope from More scopes', async () => {
  shown('#more-scopes').open = true;
  boxes().find(b => b.value === 'networks:read').checked = true;
  press(named('Create key'));
  await vi.waitFor(() => expect(shown('#key-secret')).toBeTruthy());
  expect((await call(env, 'GET', '/api/v1/keys', { auth: 'ann' })).body.items[0].scopes).toEqual(['credentials:read', 'networks:read']);
});

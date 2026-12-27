// @vitest-environment jsdom
// Site events run on after balance sharing stops, so the Sites page shows them and can stop them without it.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';

let env;
const ann = (method, path, body) => call(env, method, path, { auth: 'ann', body });
beforeEach(async () => {
  env = await testEnv(); await setFunds(env, 'ann', 5_000_000);
  await ann('POST', '/api/v1/joined', { sites: ['cronly.org', 'subetha.us'] });
  await ann('GET', '/api/v1/joined');
});
afterEach(closePage);

it('shows and stops site events while sharing is off', async () => {
  expect((await ann('POST', '/api/v1/joined/events', { topic: 't_abcdefghijklmnopqrstuvwxyz', sources: { 'cronly.org': ['run.failed'] }, budget_microdollars_per_month: 1_000_000 })).status).toBe(200);
  await ann('DELETE', '/api/v1/joined');
  await openDashboard(env, 'ann', '#sites');
  await appears('#site-events');
  expect(shown('#site-events').textContent).toContain('On: publishing to t_abcdefghijklmnopqrstuvwxyz');
  expect(shown('#site-events').textContent).toContain('cronly.org: run.failed');
  expect(shown('#site-events form, form#site-events')).toBeNull();
  press(named('Stop site events'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Site events stopped.'));
  expect((await ann('GET', '/api/v1/joined/events')).body.state).toBe('off');
  await vi.waitFor(() => expect(shown('#site-events')).toBeNull());
});

it('shows nothing about them when none run', async () => {
  await ann('DELETE', '/api/v1/joined');
  await openDashboard(env, 'ann', '#sites');
  await appears('#joined-consent');
  expect(shown('#site-events')).toBeNull();
});

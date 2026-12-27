// @vitest-environment jsdom
// The Account page saves the whole export as one file, and goes on from where it stopped when a page fails.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown } from '../../test-utils/page.js';
import { call, setFunds, testEnv } from '../../test-utils/env.js';
import { openDashboard } from '../../test-utils/local-page.js';
import { PRICES } from '../../src/utils/pricing.js';

let env; let saved;
beforeEach(async () => {
  env = await testEnv(); await setFunds(env, 'ann', 5_000_000); saved = [];
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: blob => { saved.push(blob); return 'blob:x'; }, revokeObjectURL: () => {} }));
  HTMLAnchorElement.prototype.click = () => {};
});
afterEach(() => { closePage(); delete HTMLAnchorElement.prototype.click; vi.unstubAllGlobals(); });

const file = async () => JSON.parse(await saved[0].text());

it('saves what the server keeps for the account', async () => {
  await openDashboard(env, 'ann', '#account');
  await appears('#export-result');
  press(named('Download my data'));
  await vi.waitFor(() => expect(shown('#export-result').textContent).toContain('Saved 1 page'));
  expect(await file()).toMatchObject({ format: 'dba-account-export/1', account: (await call(env, 'GET', '/api/v1/account', { auth: 'ann' })).body.account, next_cursor: null, cost_microdollars: PRICES.export, settings: {}, gates: [{ id: 'owner' }] });
});

it('joins the pages, and does not read one twice after a failure', async () => {
  const asked = []; let down = true;
  const page = { format: 'dba-account-export/1', account: 'ann', cost_microdollars: 25 };
  await openDashboard(env, 'ann', '#account', { answers: { 'GET /api/v1/export': ({ query }) => {
    const cursor = new URLSearchParams(query).get('cursor'); asked.push(cursor);
    if (!cursor) return { ...page, first_page: true, gates: [{ id: 'g' }], devices: [1], audit: [1, 2], next_cursor: 'two' };
    if (down) { down = false; return Response.json({ error: 'Busy', code: 'busy' }, { status: 503 }); }
    return { ...page, first_page: false, audit: [3], next_cursor: null };
  } } });
  await appears('#export-result');
  press(named('Download my data'));
  await vi.waitFor(() => expect(shown('#export-result').textContent).toContain('1 page was read before this'));
  expect(saved).toEqual([]);
  press(named('Download my data'));
  await vi.waitFor(() => expect(shown('#export-result').textContent).toContain('Saved 2 pages for $0.00005'));
  expect(asked).toEqual([null, 'two', 'two']);
  expect(await file()).toMatchObject({ first_page: true, gates: [{ id: 'g' }], devices: [1], audit: [1, 2, 3], next_cursor: null, cost_microdollars: 50 });
});

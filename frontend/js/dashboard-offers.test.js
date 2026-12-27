// @vitest-environment jsdom
// What the dashboard offers depends on what this server can do: group gates need a vendor that tells it
// who is in a group, and Claude Linked billing is finished on the page Anthropic sends the browser back to.
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { appears, closePage, named, press, shown } from '../../test-utils/page.js';
import { call, setFunds, settle, testEnv } from '../../test-utils/env.js';
import { circleHelpers } from '../../test-utils/circles.js';
import { gateHelpers } from '../../test-utils/gates.js';
import { openDashboard } from '../../test-utils/local-page.js';

let env;
beforeEach(async () => { env = await testEnv(); });
afterEach(closePage);

const learning = flags => { env.PROVIDER_FLAGS = JSON.stringify({ github_app: false, entra_directory: false, microsoft_operator_app: false, google_directory: false, ...flags }); };

it('offers no group gate where nothing tells it who is in a group', async () => {
  learning({});
  await openDashboard(env, 'ann', '#gates');
  await appears('#gate-totp-form');
  expect(shown('#gate-group-form')).toBeNull();
  expect(shown('#view').textContent).not.toMatch(/members? of a group/);
});

it('still asks circle members there, whose requests come as group invites', async () => {
  learning({});
  for (const who of ['alice', 'bob', 'operator']) await setFunds(env, who, 5_000_000);
  const gate = await circleHelpers(() => env).ready(['bob'], { n: 1, min_wait_s: 0 });
  const { ask } = await gateHelpers(() => env).asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gate], timeout_s: 3600 }] } }]);
  await ask(undefined, 'doc-1'); await settle(env);
  await openDashboard(env, 'bob', '#approvals');
  await appears('#group-invites table');
  expect(shown('#group-invites').textContent).toContain('hashbin:content:delete');
  press(named('Approve'));
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Approved: that was the last approval needed.'));
  expect(await ask(undefined, 'doc-1')).toMatchObject({ allow: true });
});

it('names only the vendors whose groups it can know', async () => {
  learning({ github_app: true, entra_directory: true });
  await openDashboard(env, 'ann', '#gates');
  await appears('#gate-group-form');
  expect(shown('#gate-group-form').textContent).toContain('Members of a GitHub team or Entra group approve');
  expect(shown('#gate-group-form').textContent).toContain('Link a GitHub or Microsoft Entra account');
  learning({ github_app: true, group_gates: false });
  expect((await call(env, 'GET', '/api/public/config')).body.group_gate_sources).toEqual([]);
});

/** The dashboard as Anthropic sends the browser back to it, with `kept` as the state this tab began with. */
async function returned(query, kept) {
  const sent = [];
  const answers = { 'POST /api/v1/claude/linked-billing/finish': ({ body }) => { sent.push(body); return { organization_id: 'org_acme' }; } };
  sessionStorage.setItem('dba-claude-billing', kept);
  const page = await openDashboard(env, 'ann', `?${query}`, { answers });
  await appears('#view h1');
  return { page, sent };
}

it('finishes Claude Linked billing once, on the Sites page', async () => {
  const { page, sent } = await returned('code=abcd&state=clb_1&iss=https%3A%2F%2Fplatform.claude.com', 'clb_1');
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('billed to your Claude organization org_acme'));
  expect(sent).toEqual([{ state: 'clb_1', code: 'abcd', iss: 'https://platform.claude.com' }]);
  expect(page.address.href).toMatch(/\/app\.html#sites$/);
  expect(sessionStorage.getItem('dba-claude-billing')).toBeNull();
});

it('says so when Anthropic refused, and leaves alone a return this tab did not begin', async () => {
  const refused = await returned('error=access_denied&state=clb_1', 'clb_1');
  await vi.waitFor(() => expect(shown('#flash').textContent).toContain('Anthropic did not link your Claude organization (access_denied)'));
  expect(refused.sent).toEqual([]);
  closePage();
  expect((await returned('code=abcd&state=clb_2', 'clb_1')).sent).toEqual([]);
});

const FLAGS_OFF = { github_app: false, microsoft_operator_app: false, google_operator_client: false, google_chat_app: false, anthropic_linked_billing: false };
const eventTypes = async () => (await call(env, 'GET', '/api/v1/joined/events', { auth: 'ann' })).body.available['devicebasedauth.org'].filter(type => type.endsWith('.event'));

it('offers a vendor’s own events only where they arrive, and keeps one already chosen', async () => {
  await setFunds(env, 'ann', 5_000_000);
  learning({ ...FLAGS_OFF, github_app: true, google_chat_app: true });
  expect(await eventTypes()).toEqual(['github.event', 'google.event']);
  await call(env, 'POST', '/api/v1/joined', { auth: 'ann', body: { sites: ['subetha.us'] } });
  await call(env, 'GET', '/api/v1/joined', { auth: 'ann' });
  expect((await call(env, 'POST', '/api/v1/joined/events', { auth: 'ann', body: { topic: 't_abcdefghijklmnopqrstuvwxyz', sources: { 'devicebasedauth.org': ['github.event'] }, budget_microdollars_per_month: 1_000_000 } })).status).toBe(200);
  learning(FLAGS_OFF);
  expect(await eventTypes()).toEqual(['github.event']);
});

it('asks about Claude Linked billing only where it is offered or was refused before', async () => {
  learning(FLAGS_OFF);
  await openDashboard(env, 'ann', '#account');
  await appears('#settings-form');
  expect(shown('#settings-form [name="require_zdr"]')).toBeNull();
  press(named('Save limits'));
  await vi.waitFor(() => expect(shown('#view').textContent).toContain('Saved.'));
  closePage();
  await call(env, 'PATCH', '/api/v1/account/settings', { auth: 'ann', body: { require_zdr: true } });
  await openDashboard(env, 'ann', '#account');
  await appears('#settings-form');
  expect(shown('#settings-form [name="require_zdr"]').checked).toBe(true);
});

it('asks for a Gmail topic only where mailbox routes exist', async () => {
  for (const [on, asked] of [[false, false], [true, true]]) {
    learning({ ...FLAGS_OFF, google_operator_client: on });
    await openDashboard(env, 'ann', '#links');
    await appears('#link-form');
    expect(Boolean(shown('#link-form [name="gmail_topic"]'))).toBe(asked);
    closePage();
  }
});

it('says who can pay for model calls and which gates exist', async () => {
  learning({ ...FLAGS_OFF, circles: false, google_digital_credentials: false });
  expect((await call(env, 'GET', '/api/public/config')).body).toMatchObject({ model_payers: ['link'], gate_kinds: ['owner', 'dba-device', 'totp', 'webauthn', 'webhook', 'duo', 'okta-verify'] });
});

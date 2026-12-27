// Help on the dashboard's credential, device, API access and account pages (frontend/js/help.js).
import { test, expect } from './test.js';
import { separateVisitors, signIn, fund, uniqueName, enrollViaApi, asLocal, totpCode } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();


/** Open a page of the dashboard and check its help. */
async function check(page, hash, options) {
  await page.goto(`/app.html#${hash}`);
  await expect(page.locator('#view h1')).toBeVisible();
  await expect(page.locator('#view')).not.toHaveAttribute('aria-busy', 'true');
  await expectHelp(page, options);
}

/** Sign in as a new owner with one of everything these pages list; answers its credential and its service record. */
async function ownerWithRecords(page, request) {
  const owner = uniqueName('help');
  await fund(request, owner);
  const { cid } = await enrollViaApi(request, owner, { name: 'Laptop' });
  // A service record (balance sharing), a linked identity and an enrollment token, so their lists show.
  expect((await request.post('/api/v1/joined', { headers: asLocal(owner), data: { sites: ['hashbin.org'] } })).ok()).toBeTruthy();
  expect((await request.post('/api/v1/dev/identities', { headers: asLocal(owner), data: { provider: 'github', subject: String(Math.floor(Math.random() * 1e9)), display: { login: 'octocat' } } })).ok()).toBeTruthy();
  expect((await request.post('/api/v1/enrollment-tokens', { headers: asLocal(owner), data: { name: 'Fleet', aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], max_uses: 2 } })).ok()).toBeTruthy();
  const service = (await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json()).items.find(c => c.kind === 'service');
  await signIn(page, owner);
  return { owner, cid, service };
}

test('credential, device and account pages explain every field and button', async ({ page, request }) => {
  const { cid, service } = await ownerWithRecords(page, request);
  // A field's hint is its description, not part of its name.
  await expect(page.getByLabel('State', { exact: true })).toHaveAccessibleDescription(/Active credentials work now/);

  for (const hash of ['credentials', `credential/${cid}`, `credential/${service.cid}`, 'devices', 'panic', 'issue', 'tokens', 'account', 'transactions', 'transactions/audit']) await check(page, hash);

  // The consequences of revoking are stated before the first click, and asked again after it.
  await check(page, `credential/${cid}`);
  await expect(page.locator('#revoke-area').getByRole('button', { name: 'Revoke' })).toHaveAccessibleDescription(/cannot be undone/);
  await page.locator('#revoke-area').getByRole('button', { name: 'Revoke' }).click();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.goto('/app.html#devices');
  await expect(page.getByRole('button', { name: 'Revoke device' }).first()).toHaveAccessibleDescription(/every credential bound to that device/);
  await page.getByRole('button', { name: 'Revoke device' }).first().click();
  await expectHelp(page);
  await check(page, 'panic');
  await expect(page.getByLabel('Type revoke-all to confirm')).toHaveAccessibleDescription(/Type revoke-all exactly/);
  await expect(page.locator('#panic-consequences')).toContainText('agent keys');
});

test('the API keys page explains its lists, and the secrets shown once after creating', async ({ page, request }) => {
  await ownerWithRecords(page, request);
  await check(page, 'keys');
  await page.getByLabel('Name', { exact: true }).fill('ci reader');
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#key-secret')).toContainText('dbak_');
  await expectHelp(page);
  await page.getByLabel('Agent key name').fill('managed agent');
  await page.getByRole('button', { name: /^Create agent key for/ }).click();
  await expect(page.locator('#agent-key-secret')).toContainText('dbag_');
  await expectHelp(page);
  await page.getByLabel('Product').selectOption('teams-developer-portal');
  await page.getByLabel('Name shown on the consent screen').fill('Teams agent');
  await page.getByRole('button', { name: 'Register client' }).click();
  await expect(page.locator('#oauth-client-secret')).toContainText('dbacs_');
  await expectHelp(page);
  await page.getByRole('button', { name: 'Revoke' }).first().click();
  await expectHelp(page);
});

test('hints under buttons do not push a phone-sized page sideways', async ({ page, request }) => {
  const { owner, cid } = await ownerWithRecords(page, request);
  expect((await request.post('/api/v1/keys', { headers: asLocal(owner), data: { name: 'ci reader', scopes: ['credentials:read'] } })).ok()).toBeTruthy();
  await page.setViewportSize({ width: 390, height: 844 });
  for (const hash of ['credentials', `credential/${cid}`, 'devices', 'panic', 'issue', 'tokens', 'keys', 'account', 'transactions']) {
    await check(page, hash);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), hash).toBe(true);
  }
});

test('the sign-in gate and "confirm it is you" explain every field and button', async ({ page, browser, request }) => {
  const owner = uniqueName('helplock');
  const admin = { Authorization: `LocalDev ${owner} admin` };
  await fund(request, owner);
  const created = await (await request.post('/api/v1/gates', { headers: admin, data: { kind: 'totp', label: 'Phone app' } })).json();
  const secret = created.setup.secret;
  expect((await request.post(`/api/v1/gates/${created.id}/activate`, { headers: admin, data: { code: await totpCode(secret) } })).ok()).toBeTruthy();

  // "Confirm it is you" (shown to a dashboard device asked for a recent sign-in). Making this
  // browser a device needs the approval popup on the configured origin, so the panel is opened
  // directly here, with the gate request it polls answered by the test.
  await signIn(page, owner);
  let answer = 'pending';
  await page.route('**/api/v1/session/reverify', route => route.fulfill({ json: answer === 'pending'
    ? { status: 'pending', gate_request: { id: 'grq_test', number: '42', retry_after: 60, approve_url: '/approve.html#grq_test',
      entries: [{ outcome: null, gates: [{ kind: 'totp' }, { kind: 'webauthn' }, { kind: 'dba-device' }] }],
      factors: { entries: [{ gates: [{ id: 'gate_1', kind: 'totp', label: 'Phone app' }, { id: 'gate_2', kind: 'webauthn', label: 'Key' }] }] } } }
    : { status: answer } }));
  const openPanel = () => page.evaluate(async () => {
    const { reverifyPanel } = await import('/js/dashboard-reverify.js');
    document.querySelector('#view').replaceChildren(await reverifyPanel({ retry: () => {} }));
  });
  await openPanel();
  await expect(page.locator('#reverify-number')).toHaveText('42');
  await expectHelp(page, { scope: '#view', intro: false });
  answer = 'reverified';
  await page.getByLabel('Code from Phone app').fill('123456');
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await expect(page.locator('#reverify-panel')).toContainText('Confirmed.');
  await expectHelp(page, { scope: '#view', intro: false });
  answer = 'denied';
  await openPanel();
  await expect(page.locator('#reverify-panel')).toContainText('Not confirmed');
  await expectHelp(page, { scope: '#view', intro: false });

  // The dashboard's sign-in gate holds a new session until a gate or a recovery code opens it.
  expect((await request.post('/api/v1/settings/recovery-codes', { headers: admin, data: {} })).ok()).toBeTruthy();
  expect((await request.put('/api/v1/settings/sign-in-gates', { headers: admin, data: { dashboard: [{ any: [created.id], timeout_s: 300 }] } })).ok()).toBeTruthy();
  const held = await browser.newPage();
  await held.goto('/app.html');
  await held.getByLabel('Local account name').fill(owner);
  await held.getByRole('button', { name: 'Use local account' }).click();
  await expect(held.getByRole('heading', { name: 'Confirm this sign-in' })).toBeVisible();
  await expect(held.locator('#lock-number')).toHaveText(/^\d\d$/);
  await expectHelp(held);
  await held.close();
});

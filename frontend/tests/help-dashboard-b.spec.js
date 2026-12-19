// Help on the dashboard's Approvals, Gates, Address lists and Certificate authorities pages, and on
// the page a session sees from outside the dashboard's network rule (frontend/js/help.js).
import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName, enrollViaApi, asLocal } from './helpers.js';
import { expectHelp } from './help-check.js';
import { createProof, generateKeyPair, exportPublicJwk } from '../../packages/verify/src/index.js';
import { makeRoot, signedChain } from '../../test-utils/ca.js';

separateVisitors();

const ok = async response => { expect(response.ok(), await response.text()).toBeTruthy(); return response.json(); };

test('the Approvals page explains its buttons while a request waits', async ({ page, request }) => {
  const owner = uniqueName('help-approvals');
  await fund(request, owner);
  await fund(request, 'operator');
  // A device whose grant needs the owner's approval, and a site asking whether it may act.
  const key = await ok(await request.post('/api/v1/keys', { headers: asLocal('operator'), data: { name: 'hashbin verifier', scopes: ['authorize'] } }));
  const issued = await enrollViaApi(request, owner, { name: 'Release bot', grants: [{ actions: ['hashbin:content:delete'], require: { gates: [{ any: ['owner'], timeout_s: 300 }] } }] });
  const url = 'https://hashbin.org/api/content/abc';
  const proof = await createProof({ ...issued.device, method: 'DELETE', url, credential: issued.credential });
  const asked = await (await request.post('/api/v1/authorize', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { credential: issued.credential, proof, request: { method: 'DELETE', url }, audience: 'hashbin.org', action: 'hashbin:content:delete', resource: 'abc' } })).json();
  expect(asked.code).toBe('gate_pending');

  await signIn(page, owner);
  await page.goto('/app.html#approvals');
  const approve = page.locator('#approval-list').getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeVisible();
  await expect(approve).toHaveAccessibleDescription(/recognize the device/);
  await expectHelp(page);
});

test('the Gates page explains every gate, form, sign-in setting and network rule', async ({ page }) => {
  const owner = uniqueName('help-gates');
  const headers = asLocal(owner);
  await fund(page.request, owner);
  await enrollViaApi(page.request, owner, { name: 'Phone' });
  const jwk = await exportPublicJwk((await generateKeyPair(true)).publicKey);
  await ok(await page.request.post('/api/v1/gates', { headers, data: { kind: 'webhook', label: 'Ops approvals', url: 'http://localhost:9/dba-gate', public_jwk: jwk } }));
  await ok(await page.request.post('/api/v1/gates', { headers, data: { kind: 'totp', label: 'Unfinished app' } }));
  const list = await ok(await page.request.post('/api/v1/address-lists', { headers, data: { name: 'Office', cidrs: ['203.0.113.0/24'] } }));
  await ok(await page.request.post('/api/v1/settings/recovery-codes', { headers, data: {} }));
  // A dashboard rule that keeps this browser in (separateVisitors gives it an address in
  // 2001:db8::/32), and a sign-in rule for one site, so both sections show their rules.
  await ok(await page.request.put('/api/v1/settings/sign-in-gates', { headers, data: { net: {
    dashboard: { client: { addresses: { cidrs: ['2001:db8::/32'], lists: [{ id: list.id, uri: list.uri }] } } },
    audiences: { 'cronly.org': { client: { addresses: { cidrs: ['203.0.113.0/24'] } } } }
  } } }));

  await signIn(page, owner);
  await page.goto('/app.html#gates');
  await expect(page.locator('#gate-list')).toContainText('Ops approvals');
  await expect(page.locator('#sign-in-net-rules')).toContainText('cronly.org');
  await expect(page.getByRole('button', { name: 'Save dashboard networks' })).toHaveAccessibleDescription(/Can lock you out/);
  await expectHelp(page);

  // What appears after a click: recovery codes, an authenticator app's setup, a delete's question.
  await page.getByRole('button', { name: 'Make recovery codes' }).click();
  await expect(page.locator('#recovery-codes pre')).toBeVisible();
  await page.locator('#gate-totp-form').getByLabel('Label').fill('Pixel authenticator');
  await page.getByRole('button', { name: 'Add authenticator app' }).click();
  await expect(page.locator('#gate-totp-confirm')).toBeVisible();
  await page.locator('#gate-list tr', { hasText: 'Ops approvals' }).getByRole('button', { name: 'Delete' }).click();
  await expect(page.getByRole('button', { name: 'Yes, delete' })).toBeVisible();
  await expectHelp(page);
});

test('the page shown from outside the dashboard network explains the way back in', async ({ page }) => {
  const owner = uniqueName('help-netlock');
  const headers = asLocal(owner);
  await signIn(page, owner);
  await ok(await page.request.post('/api/v1/settings/recovery-codes', { headers, data: {} }));
  await ok(await page.request.put('/api/v1/settings/sign-in-gates', { headers, data: { net: { dashboard: { client: { addresses: { cidrs: ['192.0.2.0/24'] } } } }, confirm_excludes_me: true } }));
  await page.goto('/app.html#gates');
  await page.reload();
  await expect(page.locator('#view')).toContainText('Not from this network');
  await expectHelp(page);
});

test('the Address lists and Certificate authorities pages explain their lists, forms and actions', async ({ page }) => {
  const owner = uniqueName('help-lists');
  const headers = asLocal(owner);
  await fund(page.request, owner);
  const list = await ok(await page.request.post('/api/v1/address-lists', { headers, data: { name: 'Office', cidrs: ['203.0.113.0/24'] } }));
  await signIn(page, owner);

  await page.goto('/app.html#networks');
  await expect(page.locator('#address-lists')).toContainText('Office');
  await expectHelp(page);
  await page.goto(`/app.html#networks/${list.id}`);
  await expect(page.locator('#address-list')).toHaveText('Office');
  await expect(page.getByRole('button', { name: 'Delete list' })).toHaveAccessibleDescription(/Cannot be undone/);
  await expectHelp(page);
  await page.getByRole('button', { name: 'Delete list' }).click();
  await expectHelp(page);

  await page.goto('/app.html#cas');
  await expect(page.locator('#view')).toContainText('No certificate authorities yet.');
  await expectHelp(page);
  await page.getByLabel(/^Label/).fill('Fleet devices');
  await page.getByRole('button', { name: 'Create certificate authority' }).click();
  await expect(page.locator('#ca-title')).toHaveText('Fleet devices');
  await expectHelp(page);
  const [ca] = (await ok(await page.request.get('/api/v1/cas', { headers }))).items;
  await page.getByLabel(/^Signed chain/).fill(await signedChain(await makeRoot(), ca));
  await page.getByRole('button', { name: 'Upload chain' }).click();
  await expect(page.locator('#flash')).toContainText('is active until');
  await expect(page.getByRole('button', { name: 'Upload renewed chain' })).toBeVisible();
  await expectHelp(page);
  await page.goto('/app.html#cas');
  await expect(page.locator('#ca-list')).toContainText('Fleet devices');
  await expectHelp(page);
});

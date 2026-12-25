// Help on the developer tools (frontend/tools/, frontend/js/help.js): every field and button has a
// hint, in each tool's first state and after its main interaction.
import { test, expect } from './test.js';
import { separateVisitors, fund, uniqueName, enrollViaApi, signIn, asLocal } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();

test('the tools index and the inspector explain themselves, before and after inspecting', async ({ page, request }) => {
  await page.goto('/tools/');
  await expectHelp(page);

  await page.goto('/tools/inspector.html');
  await expectHelp(page);
  // A field's hint is its description, not part of its name.
  await expect(page.getByLabel('Credential or access token')).toHaveAccessibleDescription(/three base64url parts/);
  const owner = uniqueName('help-inspect');
  await fund(request, owner);
  const issued = await enrollViaApi(request, owner, { name: 'Laptop' });
  await page.getByLabel('Credential or access token').fill(issued.credential);
  await expect(page.locator('#server-check')).toContainText('not revoked');
  await expectHelp(page);
});

test('the grant builder explains every field, with every section open', async ({ page }) => {
  await page.goto('/tools/builder.html');
  await page.getByLabel(/hashbin:content:write/).check();
  await expectHelp(page);
  await expect(page.getByLabel('Other actions')).toHaveAccessibleDescription(/Comma-separated/);

  await page.getByLabel(/Only during these times/).check();
  await page.getByRole('button', { name: 'Add a time window' }).click();
  await page.getByLabel('Location source').selectOption('device');
  await page.getByRole('button', { name: 'Add a circular area' }).click();
  await page.getByLabel('Latitude').fill('38.627123');
  await page.getByLabel('Longitude').fill('-90.199456');
  await page.getByLabel('Radius (m)').fill('150');
  await expect(page.locator('#area-privacy')).toContainText('pinpoints a place');
  await page.getByLabel('Longest round trip (ms)').fill('40');
  await page.getByRole('button', { name: /Measure this browser/ }).click();
  await expect(page.locator('#signing-time')).toContainText('ms per signature');
  await expectHelp(page);
});

test('the request signer explains its key, its fields and its output', async ({ page }) => {
  await page.goto('/tools/signer.html');
  await expect(page.locator('#jkt')).not.toBeEmpty();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Sign request' }).click();
  await expect(page.locator('#headers')).toContainText('DPoP: ey');
  await expectHelp(page);
});

test('the policy playground explains every field, before and after an example', async ({ page }) => {
  await page.goto('/tools/playground.html');
  await expect(page.locator('#verdict')).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Only through the office gateway' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('The device sends a confirmation').check();
  await expectHelp(page);
});

test('the API explorer explains each way to call, each operation\'s fields and the response', async ({ page, request }) => {
  const owner = uniqueName('help-explore');
  await fund(request, owner);
  await page.goto('/tools/explorer.html');
  await expect(page.locator('#operation-line')).toHaveText('GET /api/v1/whoami');
  await expectHelp(page);

  await signIn(page, owner);
  await page.goto('/tools/explorer.html');
  await expect(page.locator('#signed-in-as')).toContainText(owner);
  await page.getByLabel('Endpoint').selectOption({ label: 'POST /api/v1/credentials' });
  await expect(page.getByLabel(/Dry run/)).toBeChecked();
  await expect(page.getByLabel(/Dry run/)).toHaveAccessibleDescription(/charges your balance/);
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#response-status')).toBeVisible();
  await expectHelp(page);

  await page.goto('/tools/explorer.html#GET/api/v1/quote');
  await page.getByLabel(/^op \(query/).fill('renew');
  await page.getByLabel('An API key').check();
  const created = await request.post('/api/v1/keys', { headers: asLocal(owner), data: { name: 'help', scopes: ['account:read'] } });
  await page.getByLabel('API key', { exact: true }).fill((await created.json()).secret);
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#response-status')).toHaveText(/^200/);
  await expectHelp(page);
  const withPath = page.locator('#operation option').filter({ hasText: /^GET \/api\/v1\/credentials\/\{/ }).first();
  await page.getByLabel('Endpoint').selectOption({ label: await withPath.textContent() });
  await expect(page.locator('#parameters input').first()).toBeVisible();
  await expectHelp(page);
  // A body and a path parameter the description keeps once, for the operations that share them.
  await page.getByLabel('Endpoint').selectOption({ label: 'PATCH /api/v1/links/{id}' });
  await expect(page.getByLabel('id (path)')).toBeVisible();
  await expect(page.getByLabel('JSON body')).toHaveValue(/^\{/);
  await expect(page.getByLabel(/^dry_run/)).toHaveCount(0);
});

test('the location page explains sampling, the samples and the report', async ({ page, context, request }) => {
  const owner = uniqueName('help-location');
  await fund(request, owner);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 38.627, longitude: -90.199, accuracy: 20 });
  await signIn(page, owner);
  await page.goto('/tools/location.html');
  await expect(page.getByRole('button', { name: 'Use this browser as a device' })).toBeVisible();
  await expectHelp(page);
  await page.getByLabel('Areas').fill('office');
  await page.getByRole('button', { name: 'Take a sample' }).click();
  await expect(page.locator('#samples-count')).toContainText('1 sample');
  await page.getByRole('button', { name: 'Suggest checks from my samples' }).click();
  await page.getByRole('button', { name: 'Run the report' }).click();
  await expect(page.locator('.report-check').first()).toBeVisible();
  await expectHelp(page);
});

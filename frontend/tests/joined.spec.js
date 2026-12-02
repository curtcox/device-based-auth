import { test, expect } from '@playwright/test';
import { signIn, fund, separateVisitors, uniqueName } from './helpers.js';
separateVisitors();

for (const colorScheme of ['light', 'dark']) test(`Sites page at 390px (${colorScheme})`, async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.emulateMedia({ colorScheme });
  const owner = uniqueName('joined');
  await fund(request, owner); await signIn(page, owner);
  await page.getByRole('link', { name: 'Sites', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sites', exact: true })).toBeVisible();
  await expect(page.locator('#joined-total')).toContainText('µ$');
  await expect(page.getByText('Sharing is off.', { exact: false })).toBeVisible();
  await expect(page.locator('#joined-consent input[type=checkbox]')).toHaveCount(3);
  await page.locator('input[value="hashbin.org"]').check();
  await page.getByRole('button', { name: 'Save balance sharing', exact: true }).click();
  await expect(page.getByText('Sharing is active.', { exact: false })).toBeVisible();
  await expect(page.locator('input[value="hashbin.org"]')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  await page.getByRole('link', { name: 'devicebasedauth.org joined view', exact: true }).click();
  await expect(page.getByText('This is a read-only service record.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copy credential', exact: true })).toHaveCount(0);
  await page.getByRole('link', { name: 'Sites', exact: true }).click();
  await expect(page.locator('#joined-total')).toBeVisible();
  let joinedReads = 0;
  page.on('request', req => { if (req.method() === 'GET' && new URL(req.url()).pathname === '/api/v1/joined') joinedReads++; });
  await Promise.all([page.waitForResponse(r => r.url().includes('/api/v1/joined?fresh=1')), page.getByRole('button', { name: 'Refresh site balances', exact: true }).click()]);
  await expect(page.getByRole('button', { name: 'Refresh site balances', exact: true })).toBeEnabled();
  expect(joinedReads).toBe(1);
  await page.getByRole('button', { name: 'Stop sharing', exact: true }).click();
  await expect(page.getByText('Sharing is off.', { exact: false })).toBeVisible();
});

test('Site events consent on the Sites page at 390px', async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const owner = uniqueName('events');
  await fund(request, owner); await signIn(page, owner);
  await page.getByRole('link', { name: 'Sites', exact: true }).click();
  for (const site of ['cronly.org', 'subetha.us']) await page.locator(`#joined-consent input[value="${site}"]`).check();
  await page.getByRole('button', { name: 'Save balance sharing', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Site events', exact: true })).toBeVisible();
  // hashbin is not shown above, so its event types cannot be chosen.
  await expect(page.locator('input[name="type"][value="hashbin.org content.published"]')).toBeDisabled();
  await page.locator('input[name="type"][value="cronly.org run.failed"]').check();
  await page.locator('input[name="type"][value="devicebasedauth.org google.link_failed"]').check();
  await page.getByRole('button', { name: 'Save site events', exact: true }).click();
  await expect(page.getByText('On: publishing to @local-handle/events', { exact: false })).toBeVisible();
  await expect(page.locator('input[name="type"][value="cronly.org run.failed"]')).toBeChecked();
  await expect(page.locator('input[name="type"][value="devicebasedauth.org google.link_failed"]')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  await page.getByRole('link', { name: 'devicebasedauth.org site events', exact: true }).click();
  await expect(page.getByText('This is a site-events service record.', { exact: false })).toBeVisible();
  await page.getByRole('link', { name: 'Sites', exact: true }).click();
  await page.getByRole('button', { name: 'Stop site events', exact: true }).click();
  await expect(page.getByText('Site events stopped.', { exact: false })).toBeVisible();
});

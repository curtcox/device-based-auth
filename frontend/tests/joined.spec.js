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
  await page.getByRole('button', { name: 'Stop sharing', exact: true }).click();
  await expect(page.getByText('Sharing is off.', { exact: false })).toBeVisible();
});

import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName } from './helpers.js';

separateVisitors();

// STATUS B17 VX2/VX10: the Provider links page lists a link with its setup and this month's fees,
// creates one from the form, and deletes it. Verifying needs a vendor, so it stays unverified here.
test('provider links: create, see the setup and fees, delete', async ({ page }) => {
  const owner = uniqueName('links');
  await signIn(page, owner);
  await fund(page.request, owner);
  await page.getByRole('link', { name: 'Provider links', exact: true }).click();
  await expect(page.locator('#view')).toContainText('No provider links yet.');
  await page.getByLabel('Link name').fill('Research <b>project</b>');
  await page.getByLabel('Project number (digits)').fill('123456789012');
  await page.getByLabel('Workload identity pool id').fill('dba-pool');
  await page.getByLabel('Pool provider id').fill('dba-provider');
  await page.getByRole('button', { name: /Create link for/ }).click();
  const card = page.locator('article.card').filter({ hasText: 'Research' });
  await expect(card.locator('h3')).toContainText('Research <b>project</b>');
  await expect(card).toContainText('verifying');
  await expect(card).toContainText('$0.00 in DBA fees · 0 paid calls');
  await expect(card.locator('pre')).toContainText('assertion.sub ==');
  await page.locator('select[name="provider"]').selectOption('microsoft');
  await expect(page.getByLabel('Directory (tenant) id')).toBeVisible();
  await card.getByRole('button', { name: 'Delete' }).click();
  await card.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(page.locator('#view')).toContainText('No provider links yet.');
});

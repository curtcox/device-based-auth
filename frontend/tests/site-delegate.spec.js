// Letting another account act for a site (src/api/audience-delegate.js), from both accounts' dashboards.
import { test, expect } from '@playwright/test';
import { expectHelp } from './help-check.js';
import { asLocal, fund, signIn, uniqueName, separateVisitors } from './helpers.js';

separateVisitors();
test('an owner names an account, which accepts, and either can end it', async ({ page, browser }) => {
  const owner = uniqueName('owner'); const helper = uniqueName('helper');
  await fund(page.request, owner); await fund(page.request, helper);
  const name = `${owner}.localhost`;
  const registered = await page.request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name, namespace: owner, catalog: [{ action: `${owner}:read`, description: 'Read' }] } });
  expect(registered.ok(), await registered.text()).toBeTruthy();
  const context = await browser.newContext({ extraHTTPHeaders: { 'CF-Connecting-IP': '2001:db8:9::1' } });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, owner);
    await page.goto('/app.html#audiences');
    const panel = page.locator(`[data-audience="${name}"] .site-delegate`);
    await panel.getByText('Another account that may act for this site').click();
    await expectHelp(page);
    await panel.getByLabel('Account that may act for this site').fill(helper);
    await panel.getByRole('button', { name: /^Ask for/ }).click();
    await expect(page.locator('#flash')).toContainText(`Asked ${helper} to act for ${name}`);
    await expect(panel).toContainText(`You asked ${helper}. It can accept until`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    const other = await context.newPage();
    await signIn(other, helper);
    await other.goto('/app.html#audiences');
    const asked = other.locator(`[data-delegated="${name}"]`);
    await expect(asked).toContainText(`${owner} owns this site and asks your account to act for it.`);
    await expectHelp(other);
    await asked.getByRole('button', { name: 'Accept', exact: true }).click();
    await expect(asked).toContainText('You accepted. Your account may act for it from');

    await page.reload();
    await expect(panel).toContainText(`${helper} accepted. It may act for ${name} from`);
    await panel.getByRole('button', { name: 'Stop' }).click();
    await panel.getByRole('button', { name: 'Yes, stop' }).click();
    await expect(page.locator('#flash')).toContainText(`${helper} does not act for ${name}`);
    await other.reload();
    await expect(other.locator('#audience-setup-form')).toBeVisible();
    await expect(asked).toHaveCount(0);
  } finally { await context.close(); }
});

import { test, expect } from '@playwright/test';
import { fund, signIn, uniqueName, separateVisitors, startEnrollment, asLocal } from './helpers.js';

separateVisitors();
for (const colorScheme of ['light', 'dark']) test(`composite app consent and budget at 390px (${colorScheme})`, async ({ page, request }) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme });
  const owner = uniqueName('composite'); await fund(request, owner);
  expect((await request.post('/api/v1/joined', { headers: asLocal(owner), data: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } })).ok()).toBeTruthy();
  const manifest = { dba_app: 1, name: 'Doorbell log', origins: ['https://doorbell.example'], purpose: 'Keep rings and notify the owner.', grants: [
    { aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 },
    { aud: 'cronly.org', actions: ['cronly:run'], resources: ['job:doorbell--*'], budget_usd_per_month: 1 },
    { aud: 'subetha.us', actions: ['subetha:publish'], resources: ['@me/doorbell_*'], budget_usd_per_month: 1 }], budget_usd_per_month: 2 };
  const started = await startEnrollment(request, { manifest, name: 'Doorbell device' });
  await signIn(page, owner); await page.goto(`/approve.html#${started.request}`);
  await expect(page.locator('#app-approval')).toContainText('Doorbell log');
  await expect(page.locator('#app-approval')).toContainText('$7.20');
  await expect(page.getByLabel('Check the combined budget')).toHaveValue('86400');
  await page.getByRole('button', { name: /^Show linked balances/ }).click();
  await expect(page.locator('#app-balances')).toContainText('covers the requested site budget');
  await page.getByLabel('hashbin.org monthly budget ($)').fill('0.2');
  await page.getByLabel('Combined monthly budget ($)', { exact: true }).fill('0.5');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
  const polled = await (await request.get(started.poll_url)).json();
  const cred = await (await request.get(`/api/v1/credentials/${polled.cid}`, { headers: asLocal(owner) })).json();
  expect(cred.app_budget).toMatchObject({ limit_microdollars: 500000, interval_seconds: 86400 });
  expect(cred.grants[0].limits.spend_usd_per_month).toBe(0.2);
  await page.goto(`/app.html#credential/${polled.cid}`);
  await expect(page.locator('#app-budget')).toContainText('Doorbell log');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  await expect(page.locator('#app-groups')).toContainText('doorbell.example');
  await page.locator('#app-groups').getByRole('button', { name: 'Revoke app', exact: true }).click();
  await page.locator('#app-groups').getByRole('button', { name: 'Yes, revoke app', exact: true }).click();
  await expect(page.locator('#flash')).toContainText('Revoked 1 app credentials');
});

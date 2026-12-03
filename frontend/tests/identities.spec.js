import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, asLocal, uniqueName } from './helpers.js';

separateVisitors();

// STATUS B17 VX7 (GH2, MS3, GO3): the Account page lists linked vendor accounts, unlinks them, and
// starts a vendor sign-in from a Link button; on the way back it finishes only a sign-in this
// browser started. Local mode has no operator apps, so the vendor round trip itself is not run.

test('linked accounts: listed, unlinked, and Link reports a vendor that is not set up', async ({ page }) => {
  const owner = uniqueName('ident');
  await signIn(page, owner);
  const linked = await page.request.post('/api/v1/dev/identities', { headers: asLocal(owner), data: { provider: 'github', subject: '583231', display: { login: 'octocat' } } });
  expect(linked.ok()).toBeTruthy();
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  const section = page.locator('#linked-accounts');
  await expect(section).toContainText('GitHub octocat');
  await section.getByRole('button', { name: 'Link Google' }).click();
  await expect(section.locator('[role=status] .notice')).toBeVisible();
  await expect(page).toHaveURL(/\/app(\.html)?#account$/);
  await section.getByRole('button', { name: 'Unlink' }).click();
  await section.getByRole('button', { name: 'Yes, unlink' }).click();
  await expect(page.locator('#linked-accounts')).toContainText('No linked accounts yet.');
});

test('linked accounts: the vendor return finishes only a sign-in this browser started', async ({ page }) => {
  const owner = uniqueName('identret');
  await signIn(page, owner);
  const state = 'A'.repeat(32);
  // Someone else's callback link: no pending state here, so nothing is posted and the page is as usual.
  await page.goto(`/app.html?code=evil&state=${state}`);
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await expect(page.locator('#flash')).toBeEmpty();

  await page.evaluate(s => sessionStorage.setItem('dba-identity-link', s), state);
  await page.goto(`/app.html?error=access_denied&state=${state}`);
  await expect(page.locator('#flash')).toContainText('did not finish (access_denied)');
  await expect(page).toHaveURL(/\/app(\.html)?#account$/);

  await page.evaluate(s => sessionStorage.setItem('dba-identity-link', s), state);
  await page.goto(`/app.html?code=abcd&state=${state}`);
  await expect(page.locator('#flash .notice')).toBeVisible();
  await expect(page).toHaveURL(/\/app(\.html)?#account$/);
  expect(await page.evaluate(() => sessionStorage.getItem('dba-identity-link'))).toBeNull();
});

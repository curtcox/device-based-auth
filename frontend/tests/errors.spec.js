// Errors on pages link to the docs entry that says what they mean and how to fix them (js/errors.js).
import { test, expect } from '@playwright/test';
import { separateVisitors } from './helpers.js';

separateVisitors();

test('an API error links to its entry in the error reference, whichever part it is on', async ({ page, context }) => {
  await page.goto('/recover.html');
  const form = page.locator('#recover-code');
  await form.getByLabel('Account id').fill('acct_nosuchaccount');
  await form.getByLabel('Recovery code').fill('AAAA-BBBB-CCCC');
  await form.getByRole('button', { name: 'Recover' }).click();
  const link = form.getByRole('link', { name: 'What this means and how to fix it' });
  await expect(link).toHaveAttribute('href', /^\/docs\/api\/errors\.html#[a-z_]+$/);
  const id = (await link.getAttribute('href')).split('#')[1];
  const [docs] = await Promise.all([context.waitForEvent('page'), link.click()]);
  await expect(docs.locator(`section#${id}`)).toBeVisible();
  // The last part's entries are found from the first part's address too.
  await docs.goto('/docs/api/errors.html#wrong_number');
  await docs.waitForURL(/errors-\d+(\.html)?#wrong_number$/);
  await expect(docs.locator('section#wrong_number')).toContainText('Type the two-digit number');
  // The list of codes stays above the entries instead of covering the one the link opened.
  const covered = await docs.evaluate(() => {
    const box = document.querySelector('section#wrong_number h2 code').getBoundingClientRect();
    return Boolean(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('.docs-toc'));
  });
  expect(covered).toBe(false);
  expect(await docs.locator('.docs-toc').evaluate(el => getComputedStyle(el).position)).toBe('static');
});

test('only errors the API answered get a link', async ({ page }) => {
  await page.goto('/recover.html');
  const urls = await page.evaluate(async () => {
    const { errorDocsUrl } = await import('/js/errors.js');
    return [errorDocsUrl({ code: 'popup_blocked' }), errorDocsUrl({ code: 'http_error', status: 502 }), errorDocsUrl({ code: 'Not a code', status: 400 }), errorDocsUrl({ code: 'no_reverify_gate', status: 409 })];
  });
  expect(urls).toEqual([null, null, null, '/docs/accounts.html#no-gate']);
});

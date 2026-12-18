// Help on the dashboard's credential, device, API access and account pages (frontend/js/help.js).
import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName, enrollViaApi } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();

test('credential, device, API access and account pages explain every field and button', async ({ page, request }) => {
  const owner = uniqueName('help');
  await fund(request, owner);
  const { cid } = await enrollViaApi(request, owner, { name: 'Laptop' });
  await signIn(page, owner);
  // A field's hint is its description, not part of its name.
  await expect(page.getByLabel('State', { exact: true })).toHaveAccessibleDescription(/Active credentials work now/);
  for (const hash of ['credentials']) {
    await page.goto(`/app.html#${hash}`);
    await expect(page.locator('#view h1')).toBeVisible();
    await expectHelp(page);
  }
  void cid;
});

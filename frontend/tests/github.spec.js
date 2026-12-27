import { test, expect } from './test.js';
import { separateVisitors, signIn, uniqueName } from './helpers.js';

separateVisitors();

// task B12 GH1, B17 VX3: the dashboard's GitHub page. Local mode has no GitHub App (github_app is
// off), so the page says so; GitHub's install return is finished only for an install this browser
// started, and the address is cleaned either way.

test('github: the page says when the App is not open', async ({ page }) => {
  await signIn(page, uniqueName('gh'));
  // The menu leaves the page out while the App is off; old links to it still say why.
  await expect(page.getByRole('link', { name: 'GitHub', exact: true })).toBeHidden();
  await page.goto('/app.html#github');
  await expect(page.locator('#view h1')).toHaveText('GitHub');
  await expect(page.locator('#view')).toContainText('GitHub App is not open yet');
});

test('github: an install return is connected only when this browser started it', async ({ page }) => {
  await signIn(page, uniqueName('ghret'));
  await page.goto('/app.html?installation_id=42&setup_action=install&code=c0de&state=someone-elses');
  await expect(page.locator('#flash')).toContainText('not started from this browser');
  await expect(page).toHaveURL(/\/app(\.html)?#github$/);

  await page.evaluate(() => sessionStorage.setItem('dba-github-install', 'mine'));
  await page.goto('/app.html?installation_id=42&setup_action=install&code=c0de&state=mine');
  // Posted: local mode refuses it (no App), and the pending state is used up.
  await expect(page.locator('#flash .notice')).toContainText('not enabled');
  await expect(page).toHaveURL(/\/app(\.html)?#github$/);
  expect(await page.evaluate(() => sessionStorage.getItem('dba-github-install'))).toBeNull();

  await page.goto('/app.html?setup_action=request');
  await expect(page.locator('#flash')).toContainText('organization owner');
});

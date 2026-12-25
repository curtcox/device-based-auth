// With no account named, a page expects the one this browser used before, and another takes a
// deliberate choice (todo/right_account.md `^ra-remember`).
import { test, expect } from '@playwright/test';
import { uniqueName, fund, signIn, asLocal, separateVisitors, startEnrollment } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });

separateVisitors();

const SITE = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid', state: 'st', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });
const remembered = page => page.locator('#remembered-account');
const here = page => page.evaluate(() => JSON.parse(localStorage.getItem('dba-accounts-here') ?? '[]').map(a => a.account));
const signOut = page => page.getByRole('button', { name: 'Sign out' }).click();
async function useLocal(page, name) {
  await page.getByLabel('Local account name').fill(name);
  await page.getByRole('button', { name: 'Use local account' }).click();
}

test('signing in expects the account used here before; another one takes a choice', async ({ page, request }) => {
  const [mine, other] = [uniqueName('mine'), uniqueName('other')];
  await fund(request, mine); await fund(request, other);
  await signIn(page, mine);
  expect(await here(page)).toEqual([mine]);
  await signOut(page);
  await expect(remembered(page)).toContainText(`This browser last used account ${mine}`);
  await page.getByText('Is this a shared computer?').click();
  await expectHelp(page);
  // The wrong one is ended, on a page that names no account as well.
  await useLocal(page, other);
  await expect(page.locator('#sign-in-refused')).toContainText(`It was ${other}, and this browser used ${mine} before`);
  await page.reload();
  await expect(remembered(page)).toContainText(mine);
  await expect(page.locator('#app-layout')).toBeHidden();
  // Chosen on purpose, it is let in, and is the one expected next.
  await page.getByRole('button', { name: 'Use another account' }).click();
  await expect(remembered(page)).toHaveCount(0);
  await useLocal(page, other);
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  expect(await here(page)).toEqual([other, mine]);
  await signOut(page);
  await expect(remembered(page)).toContainText(other);
});

test('a request for no account in particular is approved as the account used here, or after a choice', async ({ page, request }) => {
  const [mine, other] = [uniqueName('mine'), uniqueName('other')];
  await fund(request, mine); await fund(request, other);
  await signIn(page, mine); await signOut(page);
  await expect(remembered(page)).toBeVisible();
  const start = await startEnrollment(request, { name: 'Build box' });
  await page.goto(`/approve.html#${start.request}`);
  await useLocal(page, other);
  await expect(page.locator('#sign-in-refused')).toContainText(other);
  await expect(page.getByRole('button', { name: /^Approve for/ })).toHaveCount(0);
  await useLocal(page, mine);
  await page.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
  expect((await (await request.get('/api/v1/credentials', { headers: asLocal(mine) })).json()).items).toHaveLength(1);
});

test('at a site it expects the account last used there, and says so when another is signed in', async ({ page, request }) => {
  const [there, latest] = [uniqueName('there'), uniqueName('latest')];
  await fund(request, there); await fund(request, latest);
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  await signIn(page, there);
  await page.goto(`/oauth/authorize?${SITE}`);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  await page.goto('/app.html'); await signOut(page);
  await signIn(page, latest);
  await page.goto(`/oauth/authorize?${SITE}`);
  await expect(page.locator('#suggested-account')).toContainText(`Last time, this browser signed in to cronly.org as account ${there}. Now you are signed in as ${latest}.`);
  await expectHelp(page, { intro: false });
  await page.locator('#suggested-account').getByRole('button', { name: 'Switch account' }).click();
  await expect(remembered(page)).toContainText(`Last time, this browser signed in to cronly.org as account ${there}`);
  await useLocal(page, latest);
  await expect(page.locator('#sign-in-refused')).toContainText(latest);
  await useLocal(page, there);
  await expect(page.locator('#shared-account')).toHaveText(there);
  await expect(page.locator('#suggested-account')).toHaveCount(0);
});

test('the list can be read, shortened and turned off', async ({ page, request }) => {
  const [mine, other] = [uniqueName('mine'), uniqueName('other')];
  await fund(request, mine); await fund(request, other);
  await signIn(page, other); await signOut(page); await signIn(page, mine);
  await page.goto('/app.html#account');
  const list = page.locator('#accounts-here');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: `Forget ${other}` }).click();
  expect(await here(page)).toEqual([mine]);
  await page.getByRole('button', { name: 'Stop remembering accounts here' }).click();
  await expect(list).toContainText('This browser does not remember accounts.');
  await signOut(page);
  await expect(page.getByLabel('Local account name')).toBeVisible();
  await expect(remembered(page)).toHaveCount(0);
  await useLocal(page, other);
  await expect(page.getByRole('heading', { name: 'Account', exact: true })).toBeVisible();
  expect(await here(page)).toEqual([]);
});

test('a Google sign-in that leaves the page and comes back as another account is ended', async ({ page, request }) => {
  const [mine, other] = [uniqueName('mine'), uniqueName('other')];
  await fund(request, mine); await fund(request, other);
  let person = mine;
  await googleSession(page, () => person, { redirects: true });
  const google = page.getByRole('button', { name: 'Sign in with Google or GitHub' });
  const credentials = page.getByRole('heading', { name: 'Credentials', exact: true });
  await page.goto('/app.html');
  await expect(credentials).toBeVisible();
  await signOut(page);
  await expect(remembered(page)).toContainText(`${mine} (Google or GitHub)`);
  person = other;
  await google.click();
  await expect(page.locator('#sign-in-refused')).toContainText(other);
  await expect(credentials).toBeHidden();
  expect(await here(page)).toEqual([mine]);
  await page.getByRole('button', { name: 'Use another account' }).click();
  await google.click();
  await expect(credentials).toBeVisible();
  expect(await here(page)).toEqual([other, mine]);
});

// A Google or GitHub sign-in without an account is asked about before one is created (^md-ask-first).
import { test, expect } from '@playwright/test';
import { becomeDashboardDevice, fund, separateVisitors, startEnrollment, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: 'ignoreErrors' }); });
separateVisitors();

const SITE = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid', state: 'keep-me', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });
const signedOut = page => page.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'out'); });
const google = page => page.getByRole('button', { name: 'Sign in with Google or GitHub' });
const asked = page => page.locator('#first-sign-in');

for (const redirects of [false, true]) test(`every page that signs in asks before an account is created${redirects ? ', also when signing in leaves the page' : ''}`, async ({ page, request }) => {
  const start = await startEnrollment(request);
  let owner;
  await signedOut(page); await googleSession(page, () => owner, { opened: false, redirects });
  for (const [address, after] of [['/app.html', page.getByRole('heading', { name: 'Credentials', exact: true })], [`/approve.html#${start.request}`, page.locator('#acting-account')], [`/authorize.html?${SITE}`, page.locator('#acting-account')]]) {
    owner = uniqueName('first');
    await page.goto('/pricing.html');
    await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('stub-session', 'out'); });
    await page.goto(address);
    await google(page).click();
    await expect(asked(page)).toContainText('That sign-in has no account here, and none has been created.');
    await expect(after).toHaveCount(0);
    await expectHelp(page, { intro: false });
    // It is asked again after a reload, until there is an answer.
    await page.reload();
    await expect(asked(page)).toBeVisible();
    await page.getByRole('button', { name: 'Create a new account' }).click();
    await expect(after).toBeVisible();
    await expect(asked(page)).toHaveCount(0);
  }
  await expect(page.locator('#acting-account')).toHaveText(owner);
});

test('someone who has an account uses its sign-in instead, and nothing is created for the first', async ({ page }) => {
  const [stray, mine] = [uniqueName('stray'), uniqueName('mine')];
  let owner = stray; const opened = [];
  page.on('request', r => { if (r.method() === 'POST' && r.url().endsWith('/api/v1/account')) opened.push(owner); });
  await signedOut(page); await googleSession(page, () => owner, { opened: false });
  await page.addInitScript(account => { localStorage.setItem('dba-accounts-here', JSON.stringify([{ account, used: Date.now(), provider: 'GitHub, @me', sites: {} }])); }, mine);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/app.html');
  // The account used here is expected, so say that another is meant.
  await page.getByRole('button', { name: 'Use another account' }).click();
  await google(page).click();
  await expect(asked(page).locator('#known-account')).toHaveText(`This browser has used account ${mine} before (GitHub, @me).`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Use a different sign-in' }).click();
  await expect(asked(page)).toHaveCount(0);
  owner = mine;
  await google(page).click();
  await page.getByRole('button', { name: 'Create a new account' }).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  expect(opened).toEqual([mine]);
});

test('a device that is in the account brings this browser in, whatever the sign-in was', async ({ page, browser, request }) => {
  const owner = uniqueName('home');
  await fund(request, owner);
  const other = await browser.newContext(); const phone = await other.newPage();
  await becomeDashboardDevice(phone, owner);
  await signedOut(page); await googleSession(page, uniqueName('stray'), { opened: false, devices: true });
  await page.goto('/app.html');
  await google(page).click();
  await asked(page).getByRole('button', { name: 'Use a device you already have' }).click();
  await expect(page.locator('#pair-code')).toBeVisible();
  const code = await page.locator('#pair-code').textContent();
  await phone.goto(`/pair.html#add-${code}`);
  await phone.getByRole('button', { name: 'Approve', exact: true }).click();
  // The sign-in does not open that account; it is offered, and can wait.
  await page.getByRole('button', { name: 'Not now' }).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await other.close();
});

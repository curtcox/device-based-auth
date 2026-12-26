// A page for one account ends signed in to that account, or to none (todo/right_account.md
// `^ra-pages`): a sign-in that opens another is ended, and one that was there before is left alone.
import { test, expect } from './test.js';
import { uniqueName, fund, signIn, asLocal, becomeDashboardDevice, separateVisitors, startEnrollment } from './helpers.js';
import { expectHelp } from './help-check.js';
import { googleSession } from './google.js';

separateVisitors();

const GOOGLE = { name: 'Sign in with Google or GitHub' };
const approveButton = page => page.getByRole('button', { name: /^Approve for/ });
const refused = page => page.locator('#sign-in-refused');
const approved = page => expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
async function useLocal(page, name) {
  await page.getByLabel('Local account name').fill(name);
  await page.getByRole('button', { name: 'Use local account' }).click();
}
/** Two funded accounts, and a request only the first may approve. */
async function requestFor(request) {
  const [needed, other] = [uniqueName('needed'), uniqueName('other')];
  await fund(request, needed); await fund(request, other);
  return { needed, other, start: await startEnrollment(request, { account: needed, name: 'Build box' }) };
}

test('signing in to another account is refused and leaves nothing behind, also after a reload', async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#approve-sign-in')).toContainText(`Only account ${needed} can approve it`);
  await expect(page.locator('#sign-in-alternatives')).not.toContainText('create an account');
  await useLocal(page, other);
  await expect(refused(page)).toContainText(`It was ${other}, and this page is only for ${needed}`);
  await expectHelp(page);
  await expect(page.locator('#approve-form')).toHaveCount(0);
  expect(await page.evaluate(() => Object.keys(localStorage).filter(key => key.startsWith('dba-local-user')))).toEqual([]);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Use local account' })).toBeVisible();
  await expect(page.locator('#approve-form')).toHaveCount(0);
  await useLocal(page, needed);
  await approveButton(page).click();
  await approved(page);
});

test('the named account signs in beside the one that was here', async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  await signIn(page, other);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#other-account-signed-in')).toContainText(`Only account ${needed} can approve it, and this browser is signed in to ${other}.`);
  await expect(page.locator('#request-summary')).toContainText('Build box');
  await expect(page.locator('#approve-form')).toHaveCount(0);
  await expectHelp(page);
  await page.reload();
  await expect(page.locator('#other-account-signed-in')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('dba-local-user'))).toBe(other);
  // This is the local stand-in for Google and GitHub, of which a browser holds one: it says what that costs.
  await expect(page.getByRole('button', { name: 'Use local account' })).toHaveAccessibleDescription(new RegExp(`signs you out of ${other} here`));
  await useLocal(page, needed);
  await approveButton(page).click();
  await approved(page);
});

test('Google or GitHub: a page left open goes no further when another tab changes the account', async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  let person = needed;
  await page.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'fresh'); });
  await googleSession(page, () => person);
  await page.goto(`/approve.html#${start.request}`);
  await expect(approveButton(page)).toBeVisible();
  // The tabs of a browser share one session, so this page's next request is the other person's.
  person = other;
  await page.getByLabel('Lifetime').fill('2');
  await expect(page.locator('#other-account-signed-in')).toContainText(other);
  await expect(approveButton(page)).toHaveCount(0);
});

test('a browser that is a device of another account approves as the named one, and is still that device', async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  await becomeDashboardDevice(page, other);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#other-account-signed-in')).toContainText(`${other} stays signed in.`);
  await expect(page.locator('main')).not.toContainText('private window');
  await expectHelp(page);
  await useLocal(page, needed);
  await approveButton(page).click();
  await approved(page);
  const [device] = (await (await request.get('/api/v1/credentials', { headers: asLocal(other) })).json()).items;
  expect(device.state).toBe('active');
  // The next request for it needs no signing in, and a new tab still opens the dashboard of either.
  const next = await startEnrollment(request, { account: needed, name: 'Second box' });
  await page.goto('about:blank'); await page.goto(`/approve.html#${next.request}`);
  await expect(page.locator('#acting-account')).toHaveText(needed);
  await approveButton(page).click();
  await approved(page);
  await page.goto('/app.html');
  await expect(page.locator('#strip-account')).toHaveText(needed);
  await page.getByText('2 accounts are signed in here').click();
  await expectHelp(page);
  const size = page.viewportSize();
  await page.setViewportSize({ width: 390, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.setViewportSize(size);
  await page.getByRole('button', { name: `Use ${other}` }).click();
  await expect(page.locator('#strip-account')).toHaveText(other);
  await expect(page.locator('#signed-in-as')).toContainText('This browser');
  // Signing out of one leaves the other.
  await page.getByText('2 accounts are signed in here').click();
  const row = page.locator(`#signed-in-here [data-account="${needed}"]`);
  await row.getByRole('button', { name: 'Sign out' }).click();
  await row.getByRole('button', { name: 'Yes, sign out' }).click();
  await expect(page.locator('#accounts-signed-in')).toHaveCount(0);
  await expect(page.locator('#strip-account')).toHaveText(other);
});

test('two tabs act as two accounts, each on its own', async ({ page, context, request }) => {
  const [first, second] = [uniqueName('first'), uniqueName('second')];
  await fund(request, first); await fund(request, second);
  await becomeDashboardDevice(page, first);
  const tab = await context.newPage();
  await tab.goto('/app.html');
  await expect(tab.locator('#strip-account')).toHaveText(first);
  await tab.evaluate(() => sessionStorage.setItem('dba-tab-account', ''));
  await tab.reload();
  await expect(tab.locator('#signed-in-here')).toContainText(first);
  await tab.getByRole('button', { name: 'Use another account' }).click();
  await useLocal(tab, second);
  await expect(tab.locator('#strip-account')).toHaveText(second);
  await page.reload();
  await expect(page.locator('#strip-account')).toHaveText(first);
  // Its account signed out in the other tab, this one does not go on as the first.
  await page.getByText('2 accounts are signed in here').click();
  const row = page.locator(`#signed-in-here [data-account="${second}"]`);
  await row.getByRole('button', { name: 'Sign out' }).click();
  await row.getByRole('button', { name: 'Yes, sign out' }).click();
  await expect(page.locator('#accounts-signed-in')).toHaveCount(0);
  await tab.reload();
  await expect(tab.locator('#app-layout')).toBeHidden();
  await expect(tab.locator('#remembered-account')).toContainText(second);
});

for (const redirects of [false, true]) test(`Google or GitHub: the wrong one is ended and the right one works${redirects ? ', when signing in leaves the page' : ''}`, async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  let person = other;
  await page.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'out'); });
  await googleSession(page, () => person, { redirects });
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.getByRole('button', GOOGLE)).toHaveAccessibleDescription(new RegExp(`another account than ${needed}, or none, you are signed out again and no account is created`));
  await page.getByRole('button', GOOGLE).click();
  await expect(refused(page)).toContainText(other);
  await expect(page.locator('#approve-form')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('stub-session'))).toBe('out');
  person = needed;
  await page.getByRole('button', GOOGLE).click();
  await approveButton(page).click();
  await approved(page);
});

test('Google or GitHub: a sign-in from before this page is not ended by it', async ({ page, request }) => {
  const { other, start } = await requestFor(request);
  await page.addInitScript(() => { if (!localStorage.getItem('stub-session')) localStorage.setItem('stub-session', 'fresh'); });
  await googleSession(page, other);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#other-account-signed-in')).toContainText(other);
  expect(await page.evaluate(() => localStorage.getItem('stub-session'))).toBe('fresh');
});

test('a device of another account cannot put this browser on it from a page for one account', async ({ page, request }) => {
  const { needed, other, start } = await requestFor(request);
  await page.goto(`/approve.html#${start.request}`);
  await page.getByRole('button', { name: 'Use a device you already have' }).click();
  const code = await page.locator('#pair-code').textContent();
  const as = async (name, path) => request.post(`/api/v1/pairings/${path}`, { headers: asLocal(name), data: { code } });
  expect(await (await as(other, 'claim')).json()).toMatchObject({ code: 'account_mismatch' });
  await expect(page.locator('#pair-code')).toHaveText(code);
  expect((await as(needed, 'claim')).ok()).toBe(true);
  await expect(page.locator('#pair-number')).toBeVisible();
  expect((await as(needed, 'approve')).ok()).toBe(true);
  await expect(approveButton(page)).toBeVisible();
});

/** A site of `owner`'s that accepts credentials only from the accounts given (spec/grantors.md), and a request for it. */
async function siteRequest(request, owner, grantable_by) {
  const namespace = uniqueName('grant'); const site = `${namespace}.localhost`;
  const made = await request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: site, namespace, catalog: [{ action: `${namespace}:read`, description: 'Read things.' }], grantable_by } });
  expect(made.ok(), await made.text()).toBe(true);
  return { site, start: await startEnrollment(request, { aud: [site], grants: [{ actions: [`${namespace}:read`] }] }) };
}

test('a site that accepts only its owner’s account makes the request name that account', async ({ page, request }) => {
  const [owner, other] = [uniqueName('owner'), uniqueName('other')];
  await fund(request, owner, 5_000_000);
  const { start } = await siteRequest(request, owner, 'owner');
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#request-summary')).toContainText('the only one these sites accept credentials from');
  await expect(page.locator('#approve-sign-in')).toContainText(`Only account ${owner} can approve it`);
  await useLocal(page, other);
  await expect(refused(page)).toContainText(other);
  await useLocal(page, owner);
  await approveButton(page).click();
  await approved(page);
});

test('a site that does not accept this account says so in place of Approve, and which accounts can', async ({ page, request }) => {
  const [owner, second, other] = [uniqueName('owner'), uniqueName('second'), uniqueName('other')];
  for (const who of [owner, second, other]) await fund(request, who, 5_000_000);
  const { site, start } = await siteRequest(request, owner, [second]);
  await signIn(page, other);
  await page.goto(`/approve.html#${start.request}`);
  await expect(page.locator('#grantor-refused')).toContainText(`${site} accepts credentials only from accounts its owner chose, and ${other} is not one of them.`);
  await expect(page.locator('#readiness')).toContainText(second);
  await expect(approveButton(page)).toBeHidden();
  await expectHelp(page);
  await page.getByLabel('Device name').fill('Renamed box');
  await page.locator('#readiness').getByRole('button', { name: 'Sign in to another account' }).click();
  await useLocal(page, second);
  await expect(page.getByLabel('Device name')).toHaveValue('Renamed box');
  await approveButton(page).click();
  await approved(page);
});

test('a dashboard link for one account opens as that account, and is refused in any other', async ({ page, request }) => {
  const [owner, other] = [uniqueName('owner'), uniqueName('other')];
  await fund(request, owner); await fund(request, other);
  const link = `/app.html#approvals&account=${owner}`;
  // Signed out: the wrong sign-in is refused, the right one opens the page the link names.
  await page.goto(link);
  await expect(page.locator('#sign-in-area')).toContainText(`This link is for account ${owner}, and only that one can open it.`);
  await useLocal(page, other);
  await expect(refused(page)).toContainText(other);
  await useLocal(page, owner);
  await expect(page.getByRole('heading', { name: 'Approvals', level: 1 })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('#approvals');
  // A link for another account, opened in the same tab, starts over instead of showing this one's page.
  await page.evaluate(name => { location.hash = `#gates&account=${name}`; }, other);
  await expect(page.locator('#other-account-signed-in')).toContainText(`Only account ${other} can open it, and this browser is signed in to ${owner}.`);
  await expect(page.locator('#app-layout')).toBeHidden();
  await expectHelp(page);
  await page.getByRole('link', { name: 'open the dashboard of the account you are signed in to' }).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await expect(page.locator('#signed-in-as')).toContainText(owner);
});

test('a site that names an account gets that one signed in, or an answer that it was not', async ({ page, request }) => {
  const [owner, other] = [uniqueName('owner'), uniqueName('other')];
  await fund(request, owner); await fund(request, other);
  await page.route('https://cronly.org/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at cronly' }));
  const asking = more => `/oauth/authorize?${new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid', state: 'st-1', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', ...more })}`;
  const claims = JSON.stringify({ id_token: { sub: { essential: true, value: owner } } });
  // Signed out: the wrong sign-in is ended, the right one reaches the consent.
  await page.goto(asking({ claims }));
  await expect(page.locator('#asked-account')).toContainText(owner);
  await expectHelp(page, { intro: false });
  await useLocal(page, other);
  await expect(refused(page)).toContainText(other);
  await useLocal(page, owner);
  await expect(page.locator('#shared-account')).toHaveText(owner);
  await page.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(page.url()).searchParams.get('code')).toMatch(/^dbac_/);
  // Signed in to another account: nothing to approve, a way to switch, and a way back.
  await page.goto('/'); await page.evaluate(() => localStorage.clear());
  await signIn(page, other);
  await page.goto(asking({ claims }));
  await expect(page.locator('#other-account-signed-in')).toContainText(`Only account ${owner} can sign in there from here, and this browser is signed in to ${other}.`);
  await expect(page.locator('#allow')).toHaveCount(0);
  await expectHelp(page, { intro: false });
  await page.getByRole('button', { name: 'Go back without signing in' }).click();
  await page.waitForURL(url => url.hostname === 'cronly.org');
  expect(Object.fromEntries(new URL(page.url()).searchParams)).toEqual({ error: 'access_denied', state: 'st-1', iss: expect.stringMatching(/^http/) });
  // A suggestion holds nobody to it.
  await page.goto(asking({ login_hint: owner }));
  await expect(page.locator('#suggested-account')).toContainText(`cronly.org expected account ${owner}`);
  await expect(page.locator('#allow')).toBeVisible();
  await expectHelp(page, { intro: false });
});

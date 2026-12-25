// Adding a device by pointing one at the other (spec/pairing.md): two browsers, each direction, by
// camera and by typing. The camera is a canvas read by the vendored reader, as in Safari.
import { test, expect } from '@playwright/test';
import { uniqueName, signIn, separateVisitors } from './helpers.js';
import { expectHelp } from './help-check.js';
import { cameraSeeing, pointAt } from './pair-camera.js';

separateVisitors();

const NEW = 'Use a device you already have';
/** A signed-in computer on its Devices page, and a phone with nothing in it. */
async function twoDevices({ page, browser, request }, prefix) {
  const owner = uniqueName(prefix);
  await cameraSeeing(page.context());
  await signIn(page, owner);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await context.setExtraHTTPHeaders({ 'CF-Connecting-IP': `2001:db8:ff::${Math.floor(Math.random() * 65535).toString(16)}` });
  await cameraSeeing(context);
  const phone = await context.newPage();
  const account = (await (await request.get('/api/v1/account', { headers: { Authorization: `LocalDev ${owner}` } })).json()).account;
  await page.goto('/app.html#devices');
  return { owner, account, phone, context };
}
const codeOn = async page => { await expect(page.locator('#pair-code')).toBeVisible(); return page.locator('#pair-code').textContent(); };
/** Both screens show one number; approving on the computer lets the phone in. */
async function approve(page, phone) {
  const number = await phone.locator('#pair-number').textContent();
  await expect(page.locator('#pair-number')).toHaveText(number);
  await expectHelp(page);
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#pair-added')).toBeVisible();
}
const onAccount = async (page, account) => { await page.goto('/app.html#account'); await expect(page.locator('#account-id')).toHaveText(account); };

test('the computer scans the phone\'s screen', async ({ page, browser, request }) => {
  const { account, phone, context } = await twoDevices({ page, browser, request }, 'pair-scan');
  await phone.goto('/app.html');
  // First on the panel, before every other way in.
  await expect(phone.locator('.sign-in button').first()).toHaveText(NEW);
  await phone.getByRole('button', { name: NEW }).click();
  const code = await codeOn(phone);
  await expectHelp(phone);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  await codeOn(page);
  await expectHelp(page);
  await page.getByRole('button', { name: 'Scan the other screen instead' }).click();
  // Another QR code first: the camera stays on and says so.
  await pointAt(page, 'https://example.com/');
  await expect(page.locator('#pair-camera-said')).toContainText('different QR code');
  await pointAt(page, `${new URL(page.url()).origin}/pair.html#add-${code}`);
  await approve(page, phone);
  expect(await page.evaluate(() => globalThis.cameraOn.getTracks().every(track => track.readyState === 'ended'))).toBe(true);
  // The phone goes straight on, signed in.
  await expect(phone.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await onAccount(phone, account);
  await expect(phone.locator('#account-strip')).toContainText('Signed in with this device');
  await context.close();
});

test('the phone scans the computer\'s screen, inside its own page', async ({ page, browser, request }) => {
  const { account, phone, context } = await twoDevices({ page, browser, request }, 'pair-show');
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const code = await codeOn(page);
  await phone.goto('/app.html');
  await phone.getByRole('button', { name: NEW }).click();
  await phone.getByRole('button', { name: 'Scan the other screen instead' }).click();
  await pointAt(phone, `${new URL(page.url()).origin}/pair.html#join-${code}`);
  await approve(page, phone);
  await expect(phone.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await onAccount(phone, account);
  await context.close();
});

test('without a camera, the code is typed; a wrong or refused one changes nothing', async ({ page, browser, request }) => {
  const { account, phone, context } = await twoDevices({ page, browser, request }, 'pair-type');
  await phone.goto('/pair.html');
  await expectHelp(phone);
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  await codeOn(page);
  const type = async (on, code) => { await on.getByLabel('Or type the code from the other screen').fill(code); await on.getByRole('button', { name: 'Use this code' }).click(); };
  await type(page, 'nope');
  await expect(page.locator('#add-device-section [role=alert]').first()).toContainText('8 letters and digits');
  await type(page, 'AAAA-AAAA');
  await expect(page.locator('#add-device-section')).toContainText('wrong or has run out');
  await type(page, (await codeOn(phone)).toLowerCase());
  await page.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(phone.getByText('The other device refused.')).toBeVisible();
  await phone.getByRole('button', { name: 'Start again' }).click();
  await page.getByRole('button', { name: 'Add a device', exact: true }).last().click();
  await type(page, await codeOn(phone));
  await approve(page, phone);
  await expect(phone.locator('#pair-joined')).toBeVisible();
  await onAccount(phone, account);
  await context.close();
});

test('the phone\'s own camera app opens a link, which waits for a press, and moves it out of another account', async ({ page, browser, request }) => {
  const { account, phone, context } = await twoDevices({ page, browser, request }, 'pair-link');
  await signIn(phone, uniqueName('stray'));
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  const code = await codeOn(page);
  await phone.goto(`/pair.html#join-${code}`);
  await expect(phone.locator('#pair-moves')).toContainText('leaves that account');
  await expectHelp(phone);
  expect(phone.url()).not.toContain(code);
  // Opening it did nothing: the computer still waits.
  await expect(page.locator('#pair-code')).toHaveText(code);
  await phone.getByRole('button', { name: 'Add this browser to that account' }).click();
  await approve(page, phone);
  await expect(phone.locator('#pair-joined')).toBeVisible();
  await onAccount(phone, account);
  await context.close();
});

test('a signed-in device moved to another account gives up its old credential', async ({ page, browser, request }) => {
  const first = await twoDevices({ page, browser, request }, 'pair-old');
  await first.phone.goto('/pair.html');
  await page.getByRole('button', { name: 'Add a device', exact: true }).click();
  await codeOn(page);
  await page.getByLabel('Or type the code from the other screen').fill(await codeOn(first.phone));
  await page.getByRole('button', { name: 'Use this code' }).click();
  await approve(page, first.phone);
  await expect(first.phone.locator('#pair-joined')).toBeVisible();
  // A second computer, another account: the phone moves there.
  const context = await browser.newContext(); const other = await context.newPage();
  const owner = uniqueName('pair-next');
  await signIn(other, owner);
  await other.goto('/app.html#devices');
  await other.getByRole('button', { name: 'Add a device', exact: true }).click();
  await first.phone.goto(`/pair.html#join-${await codeOn(other)}`);
  await first.phone.getByRole('button', { name: 'Add this browser to that account' }).click();
  await approve(other, first.phone);
  await expect(first.phone.locator('#pair-joined')).toBeVisible();
  const items = (await (await request.get('/api/v1/credentials', { headers: { Authorization: `LocalDev ${first.owner}` } })).json()).items;
  expect(items.map(c => c.state ?? c.status)).toEqual(['revoked']);
  await context.close(); await first.context.close();
});

test('a computer whose account has a passkey approves with one touch of it', async ({ page, browser, request }) => {
  const { owner, account, phone, context } = await twoDevices({ page, browser, request }, 'pair-passkey');
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasUserVerification: true, isUserVerified: true } });
  await page.goto('/app.html#gates');
  await page.locator('#gate-key-form').getByLabel('Label').fill('Touch ID');
  await page.getByRole('button', { name: 'Register security key' }).click();
  await expect(page.locator('#flash')).toContainText('is registered');
  await phone.goto('/pair.html');
  await page.goto('/pair.html');
  await page.getByLabel('Or type the code from the other screen').fill(await codeOn(phone));
  await page.getByRole('button', { name: 'Use this code' }).click();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(phone.locator('#pair-joined')).toBeVisible();
  // The phone is a device whose sign-in is not recent. It adds a tablet, once its own key says yes.
  await onAccount(phone, account);
  const phoneCdp = await context.newCDPSession(phone);
  await phoneCdp.send('WebAuthn.enable');
  const other = await phoneCdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasUserVerification: true, isUserVerified: true } });
  const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId });
  await phoneCdp.send('WebAuthn.addCredential', { authenticatorId: other.authenticatorId, credential: credentials[0] });
  const tabletContext = await browser.newContext(); const tablet = await tabletContext.newPage();
  await tablet.goto('/pair.html');
  await phone.goto('/pair.html');
  await phone.getByLabel('Or type the code from the other screen').fill(await codeOn(tablet));
  await phone.getByRole('button', { name: 'Use this code' }).click();
  await expect(phone.locator('#pair-number')).toHaveText(await tablet.locator('#pair-number').textContent());
  await expectHelp(phone);
  await phone.getByRole('button', { name: 'Approve with your passkey' }).click();
  await expect(phone.locator('#pair-added')).toBeVisible();
  await expect(tablet.locator('#pair-joined')).toBeVisible();
  const devices = (await (await request.get('/api/v1/devices', { headers: { Authorization: `LocalDev ${owner}` } })).json()).items;
  expect(devices).toHaveLength(2);
  await tabletContext.close(); await context.close();
});

const SITE = new URLSearchParams({ client_id: 'cronly.org', redirect_uri: 'https://cronly.org/auth/dba/callback', response_type: 'code', scope: 'openid', state: 'st-9', nonce: 'n', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });

test('signing in to a site: a phone in the wrong account, or in none, ends there in the right one', async ({ page, browser, request }) => {
  const { account, phone, context } = await twoDevices({ page, browser, request }, 'pair-site');
  await context.route('https://cronly.org/**', route => route.fulfill({ contentType: 'text/plain', body: 'back at cronly' }));
  /** The computer adds whatever shows its code on the phone. */
  const addFromComputer = async () => {
    const code = await codeOn(phone);
    await page.goto('/pair.html');
    await page.getByLabel('Or type the code from the other screen').fill(code);
    await page.getByRole('button', { name: 'Use this code' }).click();
    await approve(page, phone);
    await expect(phone.locator('#shared-account')).toHaveText(account);
  };
  // In a stray account, on the site's own page.
  await signIn(phone, uniqueName('stray'));
  await phone.goto(`/authorize.html?${SITE}`);
  await phone.getByText('Use another account', { exact: true }).click();
  await phone.getByRole('button', { name: 'Not this account? Use your other device' }).click();
  await expectHelp(phone, { intro: false });
  await addFromComputer();
  await phone.getByRole('button', { name: 'Sign in to cronly.org' }).click();
  await phone.waitForURL(url => url.hostname === 'cronly.org');
  expect(new URL(phone.url()).searchParams.get('code')).toMatch(/^dbac_/);
  // The site asked for the choice itself; keeping the account is one press.
  await phone.goto(`/oauth/authorize?${SITE}&prompt=select_account`);
  await phone.getByRole('button', { name: 'Keep the account this browser has' }).click();
  await expect(phone.locator('#shared-account')).toHaveText(account);
  await context.close();
  // In no account: the sign-in panel's first button.
  const fresh = await browser.newContext(); const tablet = await fresh.newPage();
  await tablet.goto(`/authorize.html?${SITE}`);
  await tablet.getByRole('button', { name: NEW }).click();
  await page.goto('/pair.html');
  await page.getByLabel('Or type the code from the other screen').fill(await codeOn(tablet));
  await page.getByRole('button', { name: 'Use this code' }).click();
  await approve(page, tablet);
  await expect(tablet.locator('#shared-account')).toHaveText(account);
  await fresh.close();
});

test('a code read by a device that is not signed in says so', async ({ browser }) => {
  const context = await browser.newContext(); const page = await context.newPage();
  await page.goto('/pair.html#add-K7QM-2X9D');
  await expect(page.locator('#pair-not-signed-in')).toContainText('not signed in');
  await expectHelp(page);
  await context.close();
});

test('only pages that read codes may use the camera', async ({ request }) => {
  for (const [path, camera] of [['/pair', '(self)'], ['/app', '(self)'], ['/authorize', '(self)'], ['/approve', '(self)'], ['/gate', '()'], ['/tools/location', '()'], ['/', '()']]) {
    const policy = (await request.get(path)).headers()['permissions-policy'];
    expect(policy, path).toContain(`camera=${camera}`);
    expect(policy, path).toContain('microphone=()');
  }
});

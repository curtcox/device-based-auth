// A dashboard signed in with this browser's own device confirms it is the owner through a gate
// before an operation that needs a recent sign-in (task B9, done/clerk_free_accounts.md §3.4).
import { test, expect } from '@playwright/test';
import { uniqueName, fund, signIn, asLocal, separateVisitors, startEnrollment } from './helpers.js';
import { expectHelp } from './help-check.js';
import { hotp } from '../../src/services/totp.js';

separateVisitors();

const unbase32 = text => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const out = []; for (const c of text) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; } } return new Uint8Array(out); };
const code = (secret, offset = 0) => hotp(secret, Math.floor(Date.now() / 30000) + offset);

test('a dashboard device confirms it is you with an authenticator code, then creates an API key', async ({ page, request }) => {
  const owner = uniqueName('reverify');
  await fund(request, owner);
  // An authenticator app gate, set up through the API as the owner.
  const created = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'totp', label: 'Phone app' } })).json();
  const secret = unbase32(created.setup.secret);
  expect((await request.post(`/api/v1/gates/${created.id}/activate`, { headers: asLocal(owner), data: { code: await code(secret) } })).ok()).toBeTruthy();

  // This browser becomes the dashboard's device, and the local sign-in is forgotten.
  await signIn(page, owner);
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device for the dashboard' }).click();
  const popup = await popupEvent;
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(popup.getByText('You can close this window')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('dba-local-user'));
  await page.goto('/app.html#keys');
  await expect(page.locator('#account-strip')).toContainText('Signed in with this device');

  // Creating a key needs a recent sign-in; the device asks the gate instead.
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#new-key')).toContainText('Please confirm it is you');
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await expect(page.locator('#reverify-number')).toHaveText(/^\d\d$/);
  // The activation spent this step's code; the next step's is accepted (one step of clock drift).
  await page.getByLabel('Code from Phone app').fill(await code(secret, 1));
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await expect(page.locator('#reverify-panel')).toContainText('Confirmed.');

  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#key-secret')).toHaveText(/^dbak_/);
});

/** Make this browser the owner's dashboard device and forget the local sign-in. */
async function becomeDashboardDevice(page, owner, hash) {
  await signIn(page, owner);
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device for the dashboard' }).click();
  const popup = await popupEvent;
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(popup.getByText('You can close this window')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('dba-local-user'));
  await page.goto(`/app.html${hash}`);
  await expect(page.locator('#account-strip')).toContainText('Signed in with this device');
}

async function virtualAuthenticator(page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasResidentKey: false, hasUserVerification: true, isUserVerified: true } });
}

test('registering a security key asks to confirm it is you, then retries the registration', async ({ page, request }) => {
  const owner = uniqueName('reverify-key');
  await fund(request, owner);
  const created = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'totp', label: 'Phone app' } })).json();
  const secret = unbase32(created.setup.secret);
  expect((await request.post(`/api/v1/gates/${created.id}/activate`, { headers: asLocal(owner), data: { code: await code(secret) } })).ok()).toBeTruthy();
  await virtualAuthenticator(page);
  await becomeDashboardDevice(page, owner, '#gates');

  await page.locator('#gate-key-form').getByLabel('Label').fill('YubiKey 5');
  // The message is above the forms: scrolled down to the button, the reader must still see it.
  await page.setViewportSize({ width: 1280, height: 500 });
  const register = page.getByRole('button', { name: 'Register security key' });
  await register.evaluate(button => button.scrollIntoView({ block: 'end' }));
  await expect(page.locator('#gate-list')).not.toBeInViewport();
  await register.click();
  await expect(page.locator('#gate-setup')).toContainText('Please confirm it is you');
  await expect(page.getByRole('button', { name: 'Confirm it is you' })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await page.getByLabel('Code from Phone app').fill(await code(secret, 1));
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await expect(page.locator('#reverify-panel')).toContainText('Confirmed.');
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('#flash')).toContainText('“YubiKey 5” is registered.');
  const gates = (await (await request.get('/api/v1/gates', { headers: asLocal(owner) })).json()).items;
  expect(gates.find(g => g.label === 'YubiKey 5')?.state).toBe('active');
});

test('a gate change on an account with no gate that can confirm it says how to get back in', async ({ page, request }) => {
  const owner = uniqueName('reverify-none');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner, '#gates');

  await page.getByRole('button', { name: 'Add authenticator app' }).click();
  await expect(page.locator('#flash')).toContainText('Please confirm it is you');
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  const help = page.locator('#reverify-no-gate');
  await expect(help).toContainText('This account has nothing set up that can confirm it is you.');
  await expect(help).toContainText(owner);
  // Only the ways in this account has: its sign-in, but no recovery codes or email yet.
  await expect(help).toContainText('with Google or GitHub');
  await expect(help).not.toContainText('recover the account');
  await expect(help.getByRole('link', { name: 'What this means and how to fix it' })).toHaveAttribute('href', '/docs/accounts.html#no-gate');
  expect((await (await request.get('/api/v1/gates', { headers: asLocal(owner) })).json()).items.filter(g => g.kind === 'totp')).toEqual([]);
});

/** An owner with an authenticator app gate, whose browser is their dashboard device. */
async function ownerWithPhone(page, request, prefix) {
  const owner = uniqueName(prefix);
  await fund(request, owner);
  const created = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'totp', label: 'Phone app' } })).json();
  const secret = unbase32(created.setup.secret);
  expect((await request.post(`/api/v1/gates/${created.id}/activate`, { headers: asLocal(owner), data: { code: await code(secret) } })).ok()).toBeTruthy();
  await becomeDashboardDevice(page, owner, '#gates');
  return { owner, secret };
}

test('approving a device with dba:* permissions asks to confirm it is you on the approval page, then approves', async ({ page, request }) => {
  const { secret } = await ownerWithPhone(page, request, 'reverify-approve');
  const start = await startEnrollment(request, { name: 'docs runner', aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:credentials:read'] }] });
  await page.goto(`/approve.html#${start.request}`);
  await page.getByLabel('Device name').fill('docs runner (renamed)');
  // Asked for first, naming the gate; asking for the page opened no gate request.
  await expect(page.locator('#readiness')).toContainText('Confirm it is you');
  await expect(page.locator('#readiness')).toContainText('“Phone app” (authenticator app)');
  await expect(page.getByRole('button', { name: /^Approve for/ })).toBeHidden();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await page.getByLabel('Code from Phone app').fill(await code(secret, 1));
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await expect(page.locator('#readiness-done')).toContainText('You confirmed it is you; that lasts until');
  await page.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.getByText('Approved — the device will pick up its credential')).toBeVisible();
  // The form is sent as it was, changes included.
  const poll = await (await request.get(start.poll_url.replace(/^https?:\/\/[^/]+/, ''))).json();
  expect(poll.status).toBe('approved');
  expect(JSON.parse(atob(poll.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).device.name).toBe('docs runner (renamed)');
});

test('connecting an app from a dashboard device asks to confirm it is you, then allows it', async ({ page, request, baseURL }) => {
  const { secret } = await ownerWithPhone(page, request, 'reverify-connect');
  const redirect = 'https://agent.example/oauth/callback';
  await page.route('https://agent.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the agent' }));
  const registered = await (await request.post('/oauth/register', { data: { client_name: 'Helpful Agent', redirect_uris: [redirect] } })).json();
  await page.goto(`/authorize.html?${new URLSearchParams({ client_id: registered.client_id, redirect_uri: redirect, response_type: 'code', state: 'st', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', resource: `${new URL(baseURL).origin}/mcp`, scope: 'credentials:read' })}`);
  await expect(page.locator('#readiness')).toContainText('An app you allow can act on your account');
  await expect(page.getByRole('button', { name: /^Allow / })).toBeHidden();
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await page.getByLabel('Code from Phone app').fill(await code(secret, 1));
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await page.getByRole('button', { name: /^Allow / }).click();
  await page.waitForURL(url => url.hostname === 'agent.example');
  expect(new URL(page.url()).searchParams.get('code')).toBeTruthy();
});

test('with nothing to confirm it is you, the steps name the recovery codes, and Check again finds a gate added elsewhere', async ({ page, request }) => {
  const owner = uniqueName('reverify-codes');
  await fund(request, owner);
  expect((await request.post('/api/v1/settings/recovery-codes', { headers: asLocal(owner), data: {} })).ok()).toBeTruthy();
  await becomeDashboardDevice(page, owner, '#gates');
  await page.getByRole('button', { name: 'Add authenticator app' }).click();
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await expect(page.locator('#reverify-no-gate')).toContainText('with one of your 10 unused recovery codes');
  await expectHelp(page);

  // Another browser, signed in recently, adds an authenticator app.
  const created = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'totp', label: 'Phone app' } })).json();
  const secret = unbase32(created.setup.secret);
  expect((await request.post(`/api/v1/gates/${created.id}/activate`, { headers: asLocal(owner), data: { code: await code(secret) } })).ok()).toBeTruthy();
  await page.getByRole('button', { name: 'Check again' }).click();
  await page.getByLabel('Code from Phone app').fill(await code(secret, 1));
  await page.getByRole('button', { name: 'Confirm with code' }).click();
  await expect(page.locator('#reverify-panel')).toContainText('Confirmed.');
});

test('an account with no way in at all is offered a passkey that waits, without steps that cannot work', async ({ page, request }) => {
  const owner = uniqueName('reverify-stuck');
  await fund(request, owner);
  await becomeDashboardDevice(page, owner, '#gates');
  await page.route(url => url.pathname === '/api/v1/account', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), created_via: 'signup', clerk_linked: false } }); });
  await page.getByRole('button', { name: 'Add authenticator app' }).click();
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  await expect(page.locator('#reverify-no-gate')).toContainText('starts only after 72 hours');
  await expect(page.locator('#reverify-no-gate').getByRole('button', { name: 'Add a passkey that starts in 72 hours' })).toBeVisible();
  await expect(page.locator('#reverify-no-gate ol')).toHaveCount(0);
});

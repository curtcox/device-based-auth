// Shared helpers for the browser tests. Devices made here (Node side) use the same verify library
// as everything else, so a test can create real credentials without a browser when it only needs one.
import { test, expect } from '@playwright/test';
import { generateKeyPair, exportPublicJwk, signJws, createProof } from '../../packages/verify/src/index.js';

/** A fresh local account name per test, so tests never share balances or credentials. */
export const uniqueName = (prefix = 'user') => `${prefix}-${crypto.randomUUID().slice(0, 8)}`;

/**
 * Give each test its own client IP, as separate visitors have in production; the local per-IP
 * limiter would otherwise count the whole suite as one visitor.
 */
export function separateVisitors() {
  test.beforeEach(async ({ context }, testInfo) => {
    await context.setExtraHTTPHeaders({ 'CF-Connecting-IP': ipFor(testInfo) });
  });
}
const ipFor = testInfo => `2001:db8::${(testInfo.workerIndex + 1).toString(16)}:${(testInfo.line + 1).toString(16)}:${(testInfo.retry + 1).toString(16)}`;

/** Headers for an API call as a local account. */
export const asLocal = name => ({ Authorization: `LocalDev ${name}` });

/** Add development credit to a local account. */
export async function fund(request, name, amount = 1_000_000) {
  const response = await request.post('/api/v1/dev/deposit', { headers: asLocal(name), data: { amount_microdollars: amount } });
  expect(response.ok()).toBeTruthy();
  return response.json();
}

/** On a sign-in panel: any account will do, not only the one this browser used before. */
export async function anyAccount(page) {
  await expect(page.getByLabel('Local account name')).toBeVisible();
  const another = page.getByRole('button', { name: 'Use another account' });
  if (await another.isVisible()) { await another.click(); await expect(another).toBeHidden(); }
}

/** Sign in to the dashboard as a local account (stored in localStorage, so popups share it). */
export async function signIn(page, name) {
  await page.goto('/app.html');
  await anyAccount(page);
  await page.getByLabel('Local account name').fill(name);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
}

/** Make this browser the owner's dashboard device and forget the local sign-in. */
export async function becomeDashboardDevice(page, owner) {
  await signIn(page, owner);
  await makeDevice(page);
}
/** Make this signed-in browser a device of its account, and forget the local sign-in. */
export async function makeDevice(page) {
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device for the dashboard' }).click();
  const popup = await popupEvent;
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(popup.getByText('You can close this window')).toBeVisible();
  await page.evaluate(() => localStorage.removeItem('dba-local-user'));
}

/** Another person's or device's browser: nothing stored, an address of its own, the size of a phone. */
export async function anotherBrowser(browser) {
  const part = () => Math.floor(Math.random() * 65535).toString(16);
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: { 'CF-Connecting-IP': `2001:db8:ff::${part()}:${part()}` } });
  return { context, page: await context.newPage() };
}

/** The code a pairing page shows (spec/pairing.md). */
export async function codeOn(page) { await expect(page.locator('#pair-code')).toBeVisible(); return page.locator('#pair-code').textContent(); }
/** A signed-in browser reads the code on `device`'s screen and sees the number that screen shows. */
export async function readCode(signedIn, device) {
  const code = await codeOn(device);
  await signedIn.goto('/pair.html');
  await signedIn.getByLabel('Or type the code from the other screen').fill(code);
  await signedIn.getByRole('button', { name: 'Use this code' }).click();
  await expect(signedIn.locator('#pair-number')).toHaveText(await device.locator('#pair-number').textContent());
}

/** Give this page's browser a place to keep passkeys; with `from`, the ones another page's browser has, as a passkey manager syncs them. */
export async function passkeysIn(page, from) {
  const { credentials } = page.context();
  for (const { rpId, ...passkey } of from ? await from.context().credentials.get() : []) await credentials.create(rpId, passkey);
  await credentials.install();
}
/** Register a passkey on the Gates page. */
export async function registerPasskey(page, label) {
  await passkeysIn(page);
  await page.goto('/app.html#gates');
  await page.locator('#gate-key-form').getByLabel('Label').fill(label);
  await page.getByRole('button', { name: 'Register security key' }).click();
  await expect(page.locator('#flash')).toContainText('is registered');
}

/** Start an enrollment for a new (Node-side) device. Returns the start response body. */
export async function startEnrollment(request, { aud = ['hashbin.org'], grants = [{ actions: ['hashbin:content:write'] }], manifest, confirm, account, name = 'Test device', kind = 'server' } = {}) {
  const pair = await generateKeyPair(false);
  const jwk = await exportPublicJwk(pair.publicKey);
  const signed = await signJws({ typ: 'dba-enroll+jwt', jwk }, { iat: Math.floor(Date.now() / 1000), ...(manifest ? { manifest, requested_by: manifest.origins[0] } : { aud, grants }), ...(confirm ? { confirm } : {}), ...(account ? { requested_account: account } : {}), device: { name, kind } }, pair.privateKey);
  const response = await request.post('/api/v1/enrollments', { data: { request: signed } });
  expect(response.ok()).toBeTruthy();
  return { ...await response.json(), device: { privateKey: pair.privateKey, publicJwk: jwk } };
}

/** Enroll and approve through the API; returns { credential, cid, device_id, device: { privateKey, publicJwk } }. */
export async function enrollViaApi(request, owner, options) {
  const start = await startEnrollment(request, options);
  const response = await request.post('/api/v1/enrollments/approve', { headers: asLocal(owner), data: { request: start.request } });
  expect(response.ok()).toBeTruthy();
  return { ...await response.json(), device: start.device };
}

/** Dollars from micro-dollars, formatted as the site does. */
export const usd = micro => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(micro / 1_000_000);

/**
 * Send a request signed by a device, like the SDK and CLI do: once more with the nonce when a
 * just-started account object answers 401 use_dpop_nonce (task D15).
 */
export async function sendSigned(request, { privateKey, publicJwk, credential, method, url, data }) {
  const send = async nonce => request.fetch(url, { method, data, headers: { Authorization: `DBA ${credential}`, DPoP: await createProof({ privateKey, publicJwk, method, url, credential, nonce }) } });
  const first = await send();
  if (first.status() !== 401) return first;
  const body = await first.json().catch(() => ({}));
  return body.code === 'use_dpop_nonce' && body.dpop_nonce ? send(body.dpop_nonce) : first;
}

// A new device on the same network is offered on the signed-in one (spec/pairing.md §1.1): the number on
// its screen is typed instead of scanning. Also runs in WebKit at phone size.
import { test, expect } from '@playwright/test';
import { anotherBrowser, codeOn, registerPasskey, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();
test.beforeEach(() => { test.slow(); });

const part = () => Math.floor(Math.random() * 65535).toString(16);
const at = (context, network, host) => context.setExtraHTTPHeaders({ 'CF-Connecting-IP': `${network}::${host}` });
const nearby = page => page.locator('#pair-nearby');
/** The number a new device shows for others on its network. */
const numberOn = async phone => { await codeOn(phone); return phone.locator('#pair-nearby-number strong').textContent(); };
async function connect(page, number) {
  await page.getByLabel('Number on its screen').fill(number);
  await page.getByRole('button', { name: 'Connect it' }).click();
}

/** A signed-in computer adding a device, and a phone waiting to be added, each on a network. */
async function home({ page, browser }, { apart = false } = {}) {
  const network = `2001:db8:${part()}:${part()}`;
  const owner = uniqueName('nearby');
  await signIn(page, owner);
  await at(page.context(), network, '1');
  const { page: phone, context } = await anotherBrowser(browser);
  await at(context, apart ? `2001:db8:${part()}:${part()}` : network, '2');
  await phone.goto('/app.html');
  await phone.getByRole('button', { name: 'Use a device you already have' }).click();
  await page.goto('/app.html#devices');
  return { owner, network, phone, context };
}
const add = async page => { await page.getByRole('button', { name: 'Add a device', exact: true }).click(); await codeOn(page); };

test('the phone is offered on the computer, and its number brings it in with nothing scanned', async ({ page, browser }) => {
  const { owner, phone, context } = await home({ page, browser });
  const number = await numberOn(phone);
  await expectHelp(phone);
  expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await add(page);
  await expect(nearby(page)).toContainText('Waiting on this network');
  await expect(page.locator('#pair-nearby-names')).toHaveText(/^“.+\(.+\)”$/);
  await expect(nearby(page)).not.toContainText(number);
  await expectHelp(page);
  // What is being typed survives the page's polling.
  await page.getByLabel('Number on its screen').fill(number.slice(0, 2));
  await page.waitForResponse(/pairings\/status/); await page.waitForResponse(/pairings\/status/);
  await expect(page.getByLabel('Number on its screen')).toHaveValue(number.slice(0, 2));
  await page.getByRole('button', { name: 'Connect it' }).click();
  await expect(nearby(page)).toContainText('The number has 4 digits');
  await connect(page, number);
  // Both show it now; only approving lets the phone in.
  await expect(page.locator('#pair-number')).toHaveText(number);
  await expect(phone.locator('#pair-number')).toHaveText(number);
  await expect(page.locator('#pair-network')).toContainText('same network');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(phone.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await phone.goto('/app.html#account');
  await expect(phone.locator('#account-id')).toHaveText(owner);
  await context.close();
});

test('a wrong number connects nothing, and with two devices waiting each number is its own', async ({ page, browser }) => {
  const { network, phone, context } = await home({ page, browser });
  const other = await anotherBrowser(browser);
  await at(other.context, network, '3');
  await other.page.goto('/pair.html');
  const [mine, theirs] = [await numberOn(phone), await numberOn(other.page)];
  await add(page);
  await expect(page.locator('#pair-nearby-names')).toHaveText(/”, “/);
  await connect(page, ['1111', '2222', '3333'].find(number => ![mine, theirs].includes(number)));
  await expect(page.locator('#add-device-section')).toContainText('No device waiting on this network shows that number');
  await expect(nearby(page)).toBeVisible();
  await connect(page, mine);
  await expect(phone.locator('#pair-number')).toHaveText(mine);
  await expect(other.page.locator('#pair-code')).toBeVisible();
  await page.getByRole('button', { name: 'Deny', exact: true }).click();
  await expect(phone.getByText('The other device refused.')).toBeVisible();
  await other.context.close(); await context.close();
});

test('on different networks nothing is listed, and the code works', async ({ page, browser }) => {
  const { phone, context } = await home({ page, browser }, { apart: true });
  const code = await codeOn(phone);
  await add(page);
  await page.waitForResponse(/pairings\/status/); await page.waitForResponse(/pairings\/status/);
  await expect(nearby(page)).toBeHidden();
  await page.getByLabel('Or type the code from the other screen').fill(code);
  await page.getByRole('button', { name: 'Use this code' }).click();
  await expect(page.locator('#pair-network')).toContainText('different networks');
  await context.close();
});

test('an account with a passkey still confirms before a nearby device gets in', async ({ page, browser }) => {
  const { phone, context } = await home({ page, browser });
  await registerPasskey(page, 'Home passkey');
  await page.goto('/app.html#devices');
  const number = await numberOn(phone);
  await add(page);
  await expect(nearby(page)).toBeVisible();
  await connect(page, number);
  await expect(page.getByRole('button', { name: /^Approve/ })).toBeVisible();
  await expect(phone.locator('#pair-waiting')).toBeVisible();
  await expect(phone.getByRole('heading', { name: 'Credentials', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: /^Approve/ }).click();
  await expect(phone.getByRole('heading', { name: 'Credentials', exact: true })).toBeVisible();
  await context.close();
});

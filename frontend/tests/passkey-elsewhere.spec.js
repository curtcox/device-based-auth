import { test, expect } from './test.js';
import { anotherBrowser, codeOn, fits, fund, makeDevice, passkeysIn, registerPasskey, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';

// A phone that is signed in, whose account has a passkey that is not on the phone (^passkey-elsewhere).
separateVisitors();

/**
 * `page`: a signed-in device without its account's passkey. `holder`: the browser that has it, in no
 * account, as when another device of the same person saved it.
 */
async function passkeyOnTheOther({ page, browser, request }) {
  const owner = uniqueName('elsewhere');
  await fund(request, owner);
  await signIn(page, owner);
  await registerPasskey(page, 'Work laptop');
  await page.goto('/app.html');
  await makeDevice(page);
  const other = await anotherBrowser(browser);
  await passkeysIn(other.page, page);
  const { credentials } = page.context();
  for (const { id } of await credentials.get()) await credentials.delete(id);
  await page.evaluate(() => localStorage.removeItem('dba-passkeys-here'));
  return { holder: other.page, context: other.context };
}

test('the other device answers with the passkey the signed-in one does not have', async ({ page, browser, request }) => {
  const { holder, context } = await passkeyOnTheOther({ page, browser, request });
  await holder.goto('/pair.html');
  await page.goto('/pair.html');
  await page.getByLabel('Or type the code from the other screen').fill(await codeOn(holder));
  await page.getByRole('button', { name: 'Use this code' }).click();
  await expect(page.locator('#pair-passkey')).toContainText('choose where it is');
  await expectHelp(page);
  expect(await fits(page)).toBe(true);
  await page.getByRole('button', { name: 'The passkey is on the other device' }).click();
  const number = await page.locator('#pair-confirm-number').textContent();
  const typed = holder.getByLabel('Number on your signed-in device');
  await expect(typed).toBeVisible();
  await expectHelp(holder, { intro: false });
  expect(await fits(holder)).toBe(true);
  // A wrong number confirms nothing, and can be put right.
  await typed.fill(number === '11' ? '12' : '11');
  await holder.getByRole('button', { name: 'Confirm with a passkey on this device' }).click();
  await expect(holder.locator('#pair-answer')).toContainText('two-digit number');
  await typed.fill(number);
  await holder.getByRole('button', { name: 'Confirm with a passkey on this device' }).click();
  await expect(holder.locator('#pair-answered')).toBeVisible();
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#pair-added')).toBeVisible();
  await expect(holder.locator('#pair-joined')).toBeVisible();
  await context.close();
});

test('confirming on the dashboard offers the passkey’s own device a code to read', async ({ page, browser, request }) => {
  const { holder, context } = await passkeyOnTheOther({ page, browser, request });
  await page.goto('/app.html#account');
  await page.getByRole('button', { name: 'Confirm it is you' }).click();
  const number = await page.locator('#reverify-number').textContent();
  await page.getByText('The passkey is on another device?').click();
  await expect(page.locator('.passkey-elsewhere svg')).toBeVisible();
  const link = await page.getByRole('link', { name: 'Confirm with a passkey or security key' }).getAttribute('href');
  await holder.goto(link);
  await holder.locator('#gate-number-input').fill(number);
  await holder.getByRole('button', { name: 'Approve with security key' }).click();
  await expect(holder.getByText('Approved. Thank you.')).toBeVisible();
  await expect(page.locator('#confirmation-lead')).toContainText('You confirmed it is you');
  await context.close();
});

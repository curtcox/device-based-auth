// Two devices that are both signed in (^unify-devices, spec/pairing.md §4.1): one reads the other's screen,
// both say which account they are in, and they end up in one. Also runs in WebKit at phone size.
import { test, expect } from './test.js';
import { anotherBrowser, asLocal, codeOn, becomeDashboardDevice, fund, separateVisitors, signIn, uniqueName } from './helpers.js';
import { expectHelp } from './help-check.js';
import { cameraSeeing, pointAt } from './pair-camera.js';

separateVisitors();
test.beforeEach(() => { test.slow(); });

/** A computer and a phone, each signed in to an account of its own unless `same`. */
async function twoSignedIn({ page, browser, request }, { same = false, device = false } = {}) {
  const computer = uniqueName('computer'); const mobile = same ? computer : uniqueName('phone');
  const { page: phone, context } = await anotherBrowser(browser);
  await cameraSeeing(context);
  // Making a browser a device is charged.
  if (device) await fund(request, computer);
  await (device ? becomeDashboardDevice : signIn)(page, computer); await signIn(phone, mobile);
  await page.goto('/pair.html');
  return { computer, mobile, phone, done: async () => { await context.close(); } };
}
/** The phone reads the computer's screen, from its own pairing page: by camera, or by typing in WebKit, where the test's camera shows nothing. */
async function scan(page, phone) {
  const code = await codeOn(page);
  await phone.goto('/pair.html');
  await codeOn(phone);
  if (phone.context().browser().browserType().name() === 'webkit') {
    await phone.getByLabel('Or type the code from the other screen').fill(code);
    await phone.getByRole('button', { name: 'Use this code' }).click();
    return;
  }
  await phone.getByRole('button', { name: 'Scan the other screen instead' }).click();
  await pointAt(phone, `${new URL(page.url()).origin}/pair.html#join-${code}`);
}
async function approveOn(approver, other) {
  const number = await other.locator('#pair-number').textContent();
  await expect(approver.locator('#pair-number')).toHaveText(number);
  await approver.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(approver.locator('#pair-added')).toBeVisible();
  await expect(other.locator('#pair-joined')).toBeVisible();
}
const inAccount = async (page, account) => { await page.goto('/app.html#account'); await expect(page.locator('#account-id')).toHaveText(account); };
const fits = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const devicesOf = async (request, name) => (await (await request.get('/api/v1/devices', { headers: asLocal(name) })).json()).items;

test('the phone scans the computer, sees both accounts, and joins the computer\'s', async ({ page, browser, request }) => {
  const { computer, mobile, phone, done } = await twoSignedIn({ page, browser });
  await scan(page, phone);
  for (const [screen, mine, theirs] of [[phone, mobile, computer], [page, computer, mobile]]) {
    await expect(screen.locator('#pair-different')).toBeVisible();
    await expect(screen.locator('#pair-mine')).toHaveText(mine);
    await expect(screen.locator('#pair-theirs')).toHaveText(theirs.slice(-4));
    await expectHelp(screen);
    expect(await fits(screen)).toBe(true);
  }
  expect(await devicesOf(request, computer)).toEqual([]);
  await phone.getByRole('button', { name: 'Use the other account here too' }).click();
  await approveOn(page, phone);
  await expect(phone.locator('#pair-stays')).toContainText(mobile);
  await inAccount(phone, computer);
  await done();
});

test('the phone brings the computer to its own account, which leaves its old one', async ({ page, browser, request }) => {
  const { computer, mobile, phone, done } = await twoSignedIn({ page, browser, request }, { device: true });
  await scan(page, phone);
  await phone.getByRole('button', { name: 'Use this account on the other device' }).click();
  await expect(phone.locator('#pair-invited')).toBeVisible();
  await expect(page.locator('#pair-asked')).toBeVisible();
  await expectHelp(page);
  expect(await devicesOf(request, mobile)).toEqual([]);
  await page.getByRole('button', { name: 'Move this browser to the other account' }).click();
  await approveOn(phone, page);
  await expect(page.locator('#pair-left')).toContainText(computer);
  await inAccount(page, mobile);
  await done();
});

test('the phone\'s camera app: the link compares only when pressed, and finds nothing to do in one account', async ({ page, browser }) => {
  const { phone, done } = await twoSignedIn({ page, browser }, { same: true });
  const code = await codeOn(page);
  await phone.goto(`/pair.html#join-${code}`);
  await expect(phone.getByRole('button', { name: 'Compare the two accounts' })).toBeVisible();
  await expectHelp(phone);
  await expect(page.locator('#pair-code')).toHaveText(code);
  await phone.getByRole('button', { name: 'Compare the two accounts' }).click();
  for (const screen of [phone, page]) await expect(screen.locator('#pair-same')).toContainText('in the same account already');
  await phone.getByText('Neither is the account you need?').click();
  await expect(phone.locator('#pair-neither')).toBeVisible();
  await expectHelp(phone);
  await done();
});

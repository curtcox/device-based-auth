import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName, asLocal } from './helpers.js';

separateVisitors();

test('separate people explicitly join, then see announced removal and immediate disclosure controls', async ({ browser, page, request }) => {
  const owner = uniqueName('circle-owner'), helper = uniqueName('circle-helper');
  await fund(request, owner); await fund(request, helper);
  await signIn(page, owner); await page.getByRole('link', { name: 'My circle', exact: true }).click();
  await page.locator('#circle-create').getByLabel('Circle name').fill('My family <img src=x onerror=alert(1)>');
  await page.locator('#circle-create').getByLabel('People who must approve').fill('1');
  await page.getByRole('button', { name: 'Create circle', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'My family <img src=x onerror=alert(1)>', exact: true })).toBeVisible();
  await expect(page.locator('#owned-circle img')).toHaveCount(0);
  await page.getByLabel('Their DBA account').fill(helper); await page.getByLabel('Their name', { exact: true }).fill('Pat');
  await page.getByRole('button', { name: 'Make invitation link' }).click();
  const link = await page.getByLabel('Private invitation link').inputValue();
  const context = await browser.newContext(); const recipient = await context.newPage();
  try {
    await signIn(recipient, helper); await recipient.goto(link);
    await expect(recipient.getByRole('heading', { name: 'Join a circle', exact: true })).toBeVisible();
    expect((await (await request.get('/api/v1/circle-memberships', { headers: asLocal(helper) })).json()).items).toEqual([]);
    await expect(recipient.getByText(`Protected account: ${owner}. They know you as Pat.`)).toBeVisible();
    await recipient.getByRole('button', { name: 'Join this circle', exact: true }).click();
    await expect(recipient.getByRole('heading', { name: 'My circle', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Refresh circle', exact: true }).click();
    await page.getByRole('button', { name: 'Turn circle protection on', exact: true }).click();
    await expect(page.getByText('Protection is on for services that require this circle.')).toBeVisible();
    await page.getByRole('button', { name: 'Review removing this circle', exact: true }).click();
    await expect(page.locator('#circle-review')).toContainText('24 hours');
    await expect(page.locator('#circle-review')).toContainText('Total: $0.00013');
    await page.getByRole('button', { name: 'Announce this change', exact: true }).click();
    await page.getByRole('button', { name: 'Refresh circle', exact: true }).click();
    await expect(page.locator('#circle-pending')).toContainText('waiting');
    await expect(page.locator('#circle-pending')).toContainText('1 inbox notice stored');
    await page.setViewportSize({ width: 390, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: '/tmp/p2pmfa-circle-mobile.png', fullPage: true });
    await recipient.getByRole('button', { name: 'Refresh circle', exact: true }).click();
    await expect(recipient.getByText('The person plans to remove this circle.')).toBeVisible();
    await page.getByRole('button', { name: 'Stop sharing now', exact: true }).click();
    await expect(page.locator('[data-member]')).toContainText('You stopped sharing with this person.');
    await expect(page.locator('#circle-pending')).toContainText('waiting');
    await page.getByRole('button', { name: 'Cancel change', exact: true }).click();
    await page.getByRole('button', { name: 'Keep current protection', exact: true }).click();
    await expect(page.locator('#circle-pending')).toHaveCount(0);
    await recipient.getByRole('button', { name: 'Refresh circle', exact: true }).click();
    await expect(recipient.getByText(/Status: cancelled/)).toBeVisible();
  } finally { await context.close(); }
});

test('a link cannot be accepted by a different signed-in account', async ({ page, request }) => {
  const owner = uniqueName('circle-target'), member = uniqueName('right-person'), stranger = uniqueName('wrong-person');
  for (const name of [owner, member, stranger]) await fund(request, name);
  const made = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'circle', label: 'Private circle', n: 1 } })).json();
  const invitation = await (await request.post(`/api/v1/circles/${made.id}/invitations`, { headers: { ...asLocal(owner), 'Idempotency-Key': 'private-invite' }, data: { account: member, label: 'A chosen person' } })).json();
  await signIn(page, stranger); await page.goto(invitation.join_url);
  await expect(page.locator('#view')).toContainText('Invitation is invalid, expired, or for another account');
  await expect(page.getByRole('button', { name: 'Join this circle' })).toHaveCount(0);
});

test('a circle cannot block access to its own announced exit while it holds dashboard sign-in', async ({ page, request }) => {
  const owner = uniqueName('locked-circle'), member = uniqueName('locked-helper');
  for (const name of [owner, member]) await fund(request, name);
  const id = (await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'circle', label: 'My chosen helper', n: 1 } })).json()).id;
  const invitation = await (await request.post(`/api/v1/circles/${id}/invitations`, { headers: { ...asLocal(owner), 'Idempotency-Key': 'invite' }, data: { account: member, label: 'Pat' } })).json();
  const token = decodeURIComponent(new URL(invitation.join_url).hash.slice('#circle-join/'.length));
  expect((await request.post('/api/v1/circle-invitations/accept', { headers: asLocal(member), data: { token } })).ok()).toBe(true);
  expect((await request.post(`/api/v1/gates/${id}/activate`, { headers: asLocal(owner), data: {} })).ok()).toBe(true);
  await request.post('/api/v1/settings/recovery-codes', { headers: asLocal(owner), data: {} });
  expect((await request.put('/api/v1/settings/sign-in-gates', { headers: asLocal(owner), data: { dashboard: [{ any: [id], timeout_s: 600 }] } })).ok()).toBe(true);
  await page.goto('/app.html'); await page.getByLabel('Local account name').fill(owner);
  await page.getByRole('button', { name: 'Use local account' }).click();
  await expect(page.getByRole('heading', { name: 'Confirm this sign-in', exact: true })).toBeVisible();
  await page.getByRole('link', { name: 'Stop circle sharing or start an announced 24-hour exit' }).click();
  await expect(page.getByRole('heading', { name: 'My circle', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Review removing this circle', exact: true }).click();
  await page.getByRole('button', { name: 'Announce this change', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh circle', exact: true }).click();
  await expect(page.locator('#circle-pending')).toContainText('waiting');
  await page.clock.setFixedTime(Date.now() + 86400000);
  await page.getByRole('button', { name: 'Refresh circle', exact: true }).click();
  await expect(page.locator('#circle-pending')).toContainText('waiting');
  expect((await (await request.get(`/api/v1/circles/${id}`, { headers: asLocal(owner) })).json()).state).toBe('active');
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Confirm this sign-in', exact: true })).toBeVisible();
});

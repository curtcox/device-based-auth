// The shared layout at phone width (^phone-css): nothing wider than the screen, no word, number or date
// broken in a table, a row's buttons on the screen, and fields an iPhone does not zoom in on.
import { test, expect } from './test.js';
import { separateVisitors, signIn, fund, fits, uniqueName, enrollViaApi } from './helpers.js';

separateVisitors();

const NARROW = { width: 320, height: 568 };
const PHONE = { width: 390, height: 664 };

/** Words, numbers and dates in tables that are broken across lines; ids may be. */
const brokenWords = page => page.evaluate(() => [...document.querySelectorAll('main td')].flatMap(cell => {
  const texts = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT); const broken = [];
  while (texts.nextNode()) {
    const text = texts.currentNode;
    if (text.parentElement.closest('.mono')) continue;
    for (const { 0: word, index } of text.data.matchAll(/[\p{L}\d]{3,}(?:[.,/]\d+)*/gu)) {
      const range = document.createRange(); range.setStart(text, index); range.setEnd(text, index + word.length);
      if (new Set([...range.getClientRects()].map(box => Math.round(box.top))).size > 1) broken.push(word);
    }
  }
  return broken;
}));
/** Fields whose text is small enough for an iPhone to zoom in. */
const zoomed = page => page.evaluate(() => [...document.querySelectorAll('main :is(input:not([type="checkbox"], [type="radio"]), select, textarea)')]
  .filter(field => field.getClientRects().length && parseFloat(getComputedStyle(field).fontSize) < 16).map(field => field.id || field.name || field.className));

test('pages with long words, wide tables and forms fit the narrowest phone', async ({ page }) => {
  await page.setViewportSize(NARROW);
  for (const path of ['/', '/pricing.html', '/authorize.html', '/tools/builder.html', '/tools/playground.html', '/docs/', '/docs/owner-steps.html', '/docs/agents.html',
    '/docs/concepts/provider-link.html', '/docs/api/providers.html', '/docs/api/workload.html', '/docs/api/prices.html']) {
    await page.goto(path);
    await expect(page.locator('main h1').first()).toBeVisible();
    await expect.poll(() => fits(page), path).toBe(true);
    expect(await brokenWords(page), path).toEqual([]);
    expect(await zoomed(page), path).toEqual([]);
  }
});

test('a list is one card per row on a phone, with its buttons on the screen, and a table on a computer', async ({ page, request }) => {
  const owner = uniqueName('cards');
  await fund(request, owner);
  await enrollViaApi(request, owner, { name: 'Work laptop' });
  await signIn(page, owner);
  await page.setViewportSize(PHONE);
  await page.goto('/app.html#devices');
  const row = page.getByRole('row').filter({ hasText: 'Work laptop' });
  // Still a table to a screen reader.
  await expect(row.getByRole('cell')).toHaveCount(5);
  await expect(page.getByRole('columnheader', { name: 'First seen' })).toBeAttached();
  const button = row.getByRole('button', { name: 'Revoke device' });
  const place = await button.boundingBox();
  expect(place.x + place.width).toBeLessThanOrEqual(PHONE.width);
  const cells = async () => (await row.getByRole('cell').evaluateAll(all => all.map(cell => Math.round(cell.getBoundingClientRect().left))));
  expect(new Set(await cells()).size).toBe(1);
  for (const hash of ['credentials', 'devices', 'transactions', 'roles']) {
    await page.goto(`/app.html#${hash}`);
    await expect(page.locator('#view .cards td').first()).toBeVisible();
    expect(await brokenWords(page), hash).toEqual([]);
    expect(await fits(page), hash).toBe(true);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/app.html#devices');
  await expect(row).toBeVisible();
  expect(new Set(await cells()).size).toBe(5);
});

test('gate policies fit the narrowest phone, and their fields do not zoom', async ({ page, request }) => {
  const owner = uniqueName('policies');
  await fund(request, owner);
  const registered = await request.post('/api/v1/audiences', { headers: { Authorization: `LocalDev ${owner}` }, data: { name: `${owner}.localhost`, namespace: owner, description: 'Notes', catalog: [{ action: `${owner}:notes:read`, description: 'Read notes' }] } });
  expect(registered.ok(), await registered.text()).toBeTruthy();
  await signIn(page, owner);
  await page.setViewportSize(NARROW);
  await page.goto('/app.html#audiences');
  await page.getByText('Gate policies', { exact: true }).click();
  await page.getByRole('button', { name: `Several approvals: ${owner}:notes:read` }).click();
  await expect(page.locator('.separate-approvals:visible')).toHaveCount(1);
  expect(await fits(page)).toBe(true);
  expect(await zoomed(page)).toEqual([]);
});

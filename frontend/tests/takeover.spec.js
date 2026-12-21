// Taking over a site another account registered (src/api/audience-takeover.js), against a small site served here.
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { expectHelp } from './help-check.js';
import { asLocal, fund, signIn, uniqueName, separateVisitors } from './helpers.js';

separateVisitors();
test('a site moves to the account that proves its domain, once its owner agrees', async ({ page, browser }) => {
  const owner = uniqueName('owner'); const taker = uniqueName('taker');
  await fund(page.request, owner); await fund(page.request, taker);
  let proof = null;
  const server = createServer((request, response) => {
    if (request.url !== '/.well-known/devicebasedauth.json' || !proof) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(proof);
  });
  await new Promise(resolve => server.listen(0, resolve));
  const name = `localhost:${server.address().port}`;
  const context = await browser.newContext({ extraHTTPHeaders: { 'CF-Connecting-IP': '2001:db8:7::1' } });
  try {
    const registered = await page.request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name, namespace: owner, catalog: [{ action: `${owner}:read`, description: 'Read' }] } });
    expect(registered.ok()).toBeTruthy();
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, taker);
    await page.goto('/app.html#audiences');
    await page.locator('#audience-setup-form').getByLabel('Domain name').fill(name);
    await page.getByRole('button', { name: 'Register', exact: true }).click();
    await page.getByText('I run this site').click();
    const offer = page.locator('.takeover-offer');
    await expect(offer).toContainText('its owner is told and may refuse for 7 days');
    await expectHelp(page);
    await offer.getByRole('button', { name: /^Take over for/ }).click();
    await expect(offer).toContainText('The site does not publish the proof yet.');
    proof = await offer.locator('pre').textContent();
    await offer.getByRole('button', { name: /^Take over for/ }).click();
    await expect(page.locator('#flash')).toContainText(`Asked for ${name}. Its owner was told`);
    const asked = page.locator(`[data-takeover="${name}"]`);
    await expect(asked).toContainText('may refuse. You can take it from');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    // The owner sees it on every dashboard page.
    const other = await context.newPage();
    await signIn(other, owner);
    const warning = other.locator(`.takeover-warning[data-audience="${name}"]`);
    await expect(warning).toContainText(`The account ${taker} proved that it runs the domain.`);
    await expectHelp(other);
    await other.getByRole('button', { name: 'Hand it over now' }).click();
    await other.getByRole('button', { name: 'Yes, hand it over now' }).click();
    await expect(other.locator('#flash')).toContainText(`${taker} can now take ${name}`);
    await expect(warning).toContainText('You agreed, so it can take the site at any time.');

    await page.reload();
    await expect(asked).toContainText('Its owner agreed');
    await expectHelp(page);
    await asked.getByRole('button', { name: /^Finish for/ }).click();
    await expect(page.locator('#flash')).toContainText(`${name} now belongs to this account`);
    await expect(page.locator(`[data-audience="${name}"]`)).toBeVisible();
    await other.reload();
    await expect(other.locator('#balance')).toBeVisible();
    await expect(warning).toHaveCount(0);
  } finally { await context.close(); server.close(); }
});

test('an owner refuses from the notice, and the account that asked sees it', async ({ page }) => {
  const owner = uniqueName('owner'); const taker = uniqueName('taker');
  await fund(page.request, owner); await fund(page.request, taker);
  let proof = '';
  const server = createServer((request, response) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(proof));
  await new Promise(resolve => server.listen(0, resolve));
  const name = `localhost:${server.address().port}`;
  try {
    const post = (who, path, data) => page.request.post(path, { headers: asLocal(who), ...(data ? { data } : {}) }).then(r => r.json());
    await post(owner, '/api/v1/audiences', { name, namespace: owner, catalog: [{ action: `${owner}:read`, description: 'Read' }] });
    proof = JSON.stringify((await post(taker, `/api/v1/audiences/${encodeURIComponent(name)}/domain-proof`)).document);
    expect((await post(taker, `/api/v1/audience-takeovers/${encodeURIComponent(name)}`)).outcome).toBe('waiting');
    await signIn(page, owner);
    await page.getByRole('button', { name: 'Refuse' }).click();
    await page.getByRole('button', { name: 'Yes, refuse' }).click();
    await expect(page.locator('#flash')).toContainText(`${name} stays in this account`);
    await expect(page.locator('.takeover-warning')).toHaveCount(0);
    const { items } = await page.request.get('/api/v1/audience-takeovers', { headers: asLocal(taker) }).then(r => r.json());
    expect(items).toMatchObject([{ name, state: 'refused' }]);
  } finally { server.close(); }
});

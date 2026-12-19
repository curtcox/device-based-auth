// Registering a site from its domain alone (spec/audience-setup.md), against a small site served here.
import { createServer } from 'node:http';
import { test, expect } from '@playwright/test';
import { expectHelp } from './help-check.js';
import { fund, signIn, uniqueName, separateVisitors } from './helpers.js';

separateVisitors();
test('a site that publishes a setup file is registered, updated and linked from its domain alone', async ({ page, browser }) => {
  const owner = uniqueName('site'); const visitor = uniqueName('visitor');
  await fund(page.request, owner); await fund(page.request, visitor);
  const site = { accounts: [], description: 'Notes you can share', catalog: [{ action: `${owner}:session`, description: 'Sign in' }] };
  const server = createServer((request, response) => {
    if (request.url !== '/.well-known/dba-audience.json') { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      format: 'dba-audience/1', hostname: request.headers.host, accounts: site.accounts, link_url: `http://${request.headers.host}/account`,
      audience: { namespace: owner, description: site.description, catalog: site.catalog }
    }));
  });
  await new Promise(resolve => server.listen(0, resolve));
  const name = `localhost:${server.address().port}`;
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await signIn(page, owner);
    await page.goto('/app.html#audiences');
    const result = page.locator('#audience-setup-result');
    const register = async p => { await p.locator('#audience-setup-form').getByLabel('Domain name').fill(name); await p.getByRole('button', { name: 'Register', exact: true }).click(); };
    await register(page);
    await expect(result).toContainText('does not name your account as its owner');
    await expect(result).toContainText(owner);

    site.accounts = [owner];
    await register(page);
    await expect(page.locator('#flash')).toContainText(`Registered ${name}`);
    const panel = page.locator(`[data-audience="${name}"]`);
    await expect(panel).toContainText('Notes you can share');
    await panel.getByRole('button', { name: /^Check the site for updates/ }).click();
    await expect(panel).toContainText('is registered and up to date');

    site.description = '<b>New</b> notes'; site.catalog = [{ action: `${owner}:read`, description: 'Read' }];
    await panel.getByRole('button', { name: /^Check the site for updates/ }).click();
    await expect(panel.locator('.audience-review')).toContainText('Notes you can share → <b>New</b> notes');
    await expect(panel.locator('.audience-review')).toContainText(`Adds ${owner}:read`);
    await expect(panel.locator('.audience-review')).toContainText(`Removes ${owner}:session`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await expectHelp(page);
    await panel.getByRole('button', { name: /^Apply update for/ }).click();
    await expect(page.locator('#flash')).toContainText(`Updated ${name}`);
    await expect(page.locator(`[data-audience="${name}"]`)).toContainText('<b>New</b> notes');

    const context = await browser.newContext(); const other = await context.newPage();
    await signIn(other, visitor);
    await other.goto('/app.html#audiences');
    await register(other);
    await expect(other.locator('#audience-setup-result')).toContainText('already registered by its owner');
    await expect(other.getByRole('link', { name: `Connect your account at ${name}` })).toHaveAttribute('href', `http://${name}/account`);
    await context.close();
  } finally { await new Promise(resolve => server.close(resolve)); }
});

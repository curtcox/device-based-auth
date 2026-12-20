import { test, expect } from '@playwright/test';
import { asLocal, fund, separateVisitors, uniqueName } from './helpers.js';

separateVisitors();

// Signing in to a site that signs devices in (spec/device-sign-in.md): no account is asked for.
test('a browser asks to be let in once, then signs in as itself', async ({ page, request }) => {
  const owner = uniqueName('portal'); const site = `${owner}.localhost`; const callback = 'https://back.example/cb';
  await fund(request, owner);
  const registered = await request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: site, namespace: owner, description: 'A hidden portal', catalog: [{ action: `${owner}:sign-in`, description: 'Sign in' }], redirect_uris: [callback], sign_in_subject: 'device' } });
  expect(registered.ok()).toBeTruthy();
  await page.route('https://back.example/**', route => route.fulfill({ status: 200, contentType: 'text/plain', body: 'back at the portal' }));
  const query = new URLSearchParams({ client_id: site, redirect_uri: callback, response_type: 'code', scope: 'openid', state: 'st-1', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256' });
  const back = async () => { await page.waitForURL(url => url.hostname === 'back.example'); return new URL(page.url()).searchParams; };

  await page.goto(`/oauth/authorize?${query}`);
  await expect(page.locator('#client-name')).toContainText(site);
  await expect(page.getByLabel('Local account name')).toHaveCount(0);
  await page.getByRole('button', { name: 'Cancel' }).click();
  const refused = await back();
  expect([refused.get('error'), refused.get('state')]).toEqual(['access_denied', 'st-1']);

  await page.goto(`/authorize.html?${query}`);
  await page.getByLabel('Name for this browser').fill('Ann’s laptop');
  await page.getByRole('button', { name: 'Ask to be let in' }).click();
  const ticket = (await page.locator('#approval-link').getAttribute('href')).split('#')[1];
  expect((await request.post('/api/v1/enrollments/approve', { headers: asLocal(owner), data: { request: ticket } })).ok()).toBeTruthy();
  await expect(page.locator('#shared-device')).toHaveText('Ann’s laptop', { timeout: 15000 });
  await expect(page.locator('#shared-account')).toHaveText(owner);
  await page.getByRole('button', { name: `Sign in to ${site}` }).click();
  const first = await back();
  expect(first.get('code')).toMatch(/^dbac_/);
  expect(first.get('state')).toBe('st-1');

  // Next time it is not asked again; once its permission is withdrawn, it is.
  await page.goto(`/authorize.html?${query}`);
  await expect(page.getByRole('button', { name: `Sign in to ${site}` })).toBeVisible();
  const cid = await page.locator('#authorize-root dd .mono').last().textContent();
  expect((await request.delete(`/api/v1/credentials/${cid}`, { headers: asLocal(owner) })).ok()).toBeTruthy();
  await page.getByRole('button', { name: `Sign in to ${site}` }).click();
  await expect(page.locator('#device-status')).toContainText('permission was withdrawn');
  await expect(page.getByRole('button', { name: 'Ask to be let in' })).toBeVisible();
});

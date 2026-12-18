import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName } from './helpers.js';

separateVisitors();

// task B17 VX2/VX10: the Provider links page lists a link with its setup and this month's fees,
// creates one from the form, and deletes it. Verifying needs a vendor, so it stays unverified here.
test('provider links: create, see the setup and fees, delete', async ({ page }) => {
  const owner = uniqueName('links');
  await signIn(page, owner);
  await fund(page.request, owner);
  await page.getByRole('link', { name: 'Provider links', exact: true }).click();
  await expect(page.locator('#view')).toContainText('No provider links yet.');
  await page.getByLabel('Link name').fill('Research <b>project</b>');
  await page.getByLabel('Project number (digits)').fill('123456789012');
  await page.getByLabel('Workload identity pool id').fill('dba-pool');
  await page.getByLabel('Pool provider id').fill('dba-provider');
  await page.getByLabel('Monthly DBA fee cap ($, optional)', { exact: true }).fill('0.50');
  await page.getByRole('button', { name: /Create link for/ }).click();
  const card = page.locator('article.card').filter({ hasText: 'Research' });
  await expect(card.locator('h3')).toContainText('Research <b>project</b>');
  await expect(card).toContainText('verifying');
  await expect(card).toContainText('$0.00 in DBA fees · 0 paid calls');
  await expect(card).toContainText('$0.50 (500,000 µ$)');
  await expect(card.locator('pre')).toContainText('assertion.sub ==');
  await card.getByText('Change monthly cap', { exact: true }).click();
  await card.getByLabel('Monthly DBA fee cap ($, optional)', { exact: true }).fill('0.00002');
  await card.getByRole('button', { name: /Save cap for/ }).click();
  await expect(card).toContainText('$0.00002 (20 µ$)');
  await card.getByText('Change monthly cap', { exact: true }).click();
  await card.getByLabel('Monthly DBA fee cap ($, optional)', { exact: true }).fill('');
  await card.getByRole('button', { name: /Save cap for/ }).click();
  await expect(card).toContainText('No cap');
  await page.locator('select[name="provider"]').selectOption('microsoft');
  await expect(page.getByLabel('Directory (tenant) id')).toBeVisible();
  await card.getByRole('button', { name: 'Delete' }).click();
  await card.getByRole('button', { name: 'Yes, delete' }).click();
  await expect(page.locator('#view')).toContainText('No provider links yet.');
});

// task B17 VX7 G6: an Azure graph link's card has an Entra group sync panel that loads its state
// when opened; starting a sync waits until the link is verified.
test('provider links: the Entra group sync panel on a graph link', async ({ page }) => {
  const owner = uniqueName('dirsync');
  await signIn(page, owner);
  await fund(page.request, owner);
  await page.getByRole('link', { name: 'Provider links', exact: true }).click();
  await page.locator('select[name="provider"]').selectOption('microsoft');
  await page.getByLabel('Link name').fill('Entra');
  await page.getByLabel('Directory (tenant) id').fill('11111111-2222-3333-4444-555555555555');
  await page.getByLabel('Application (client) id').fill('aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee');
  await page.getByRole('button', { name: /Create link for/ }).click();
  const card = page.locator('article.card').filter({ hasText: 'Entra' });
  await expect(card.locator('h3')).toContainText('verifying');
  await expect(card.getByText('Google group sync')).toHaveCount(0);
  await card.getByText('Entra group sync', { exact: true }).click();
  const panel = card.locator('details.directory-sync');
  await expect(panel).toContainText('GroupMember.Read.All');
  await expect(panel).toContainText('Statusoff');
  await expect(panel).toContainText('Verify this link before starting a sync.');
});

// task B19 C5: a Twilio link takes its secret in a password field, sends it once, and never shows it.
test('provider links: a Twilio link seals its secret', async ({ page }) => {
  const owner = uniqueName('twilio');
  await signIn(page, owner);
  await fund(page.request, owner);
  await page.getByRole('link', { name: 'Provider links', exact: true }).click();
  await page.locator('select[name="provider"]').selectOption('twilio');
  await page.getByLabel('Link name').fill('Guarded line');
  await page.getByLabel('Account SID (AC…)').fill(`AC${'a'.repeat(32)}`);
  await page.getByLabel('Your Twilio number (+15551234567)').fill('+15550001111');
  const secret = page.getByLabel(/Auth token, or API key secret/);
  await expect(secret).toHaveAttribute('type', 'password');
  await secret.fill('b'.repeat(32));
  await page.getByRole('button', { name: /Create link for/ }).click();
  const card = page.locator('article.card').filter({ hasText: 'Guarded line' });
  await expect(card).toContainText('verifying');
  await expect(page.locator('#view')).not.toContainText('b'.repeat(32));
});

// ^oidc-broker-links: a cloudflare-sts link shows the broker's provider entry and Cedar policy.
test('provider links: an OIDC broker link gives the broker its config and policy', async ({ page }) => {
  const owner = uniqueName('broker');
  await signIn(page, owner);
  await fund(page.request, owner);
  await page.getByRole('link', { name: 'Provider links', exact: true }).click();
  await page.locator('select[name="provider"]').selectOption('oidc_broker');
  await page.getByLabel('Link name').fill('Cloudflare deploys');
  await page.getByLabel('Broker URL (https://…)').fill('https://cloudflare-sts-api.example.workers.dev');
  await page.getByLabel('Broker profiles, space-separated').fill('deploy');
  await page.getByRole('button', { name: /Create link for/ }).click();
  const card = page.locator('article.card').filter({ hasText: 'Cloudflare deploys' });
  await expect(card).toContainText('verifying');
  await expect(card.getByLabel('config')).toContainText('name     = "org.devicebasedauth"');
  await expect(card.getByLabel('policy')).toContainText('Profile::Action::"deploy"');
});

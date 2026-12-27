// Help on the dashboard's Sites, Audiences, My circle (and joining one), Provider links, GitHub and
// Linked devices pages (frontend/js/help.js): every field and button says what it does, in each state the pages
// can be in. Features that are off locally (Claude Linked billing, the GitHub App) are shown
// through stubbed API answers.
import { test, expect } from './test.js';
import { separateVisitors, signIn, fund, uniqueName, asLocal } from './helpers.js';
import { expectHelp } from './help-check.js';

separateVisitors();

/** Open the dashboard at a page and wait for its heading. */
async function open(page, hash, heading) {
  await page.goto(`/app.html#${hash}`);
  await page.reload();
  await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
}

test('the Sites page explains sharing, alerts, site events and Claude Linked billing', async ({ page, request }) => {
  const owner = uniqueName('help-sites');
  await fund(request, owner);
  await signIn(page, owner);
  await open(page, 'sites', 'Sites');
  await expect(page.locator('#joined-total')).toBeVisible();
  await expectHelp(page);
  // The "Show this balance here" hint is the checkbox's description, not its name.
  await expect(page.locator('#joined-consent input[value="cronly.org"]')).toHaveAccessibleDescription(/read-only|only read/);

  for (const site of ['cronly.org', 'subetha.us']) await page.locator(`#joined-consent input[value="${site}"]`).check();
  await page.getByRole('button', { name: 'Save balance sharing', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Site events', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Low-balance alerts', exact: true })).toBeVisible();
  await expectHelp(page);

  await page.locator('input[name="type"][value="cronly.org run.failed"]').check();
  await page.getByRole('button', { name: 'Save site events', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Stop site events', exact: true })).toBeVisible();
  await expectHelp(page);

  for (const connected of [false, true]) {
    await page.route('**/api/v1/claude/linked-billing', route => route.fulfill({ json: {
      enabled: true, configured: true, connected, require_zdr: false, status: connected ? 'live' : 'off',
      ...(connected ? { organization_id: 'org-help', connection_id: 'ocon_help', spend_month: { month: '2026-12', microdollars: 0, calls: 0 } } : {}),
      disclosure: 'Requests billed through Claude Linked billing run in devicebasedauth.org’s Anthropic organization.'
    } }));
    await open(page, 'sites', 'Sites');
    await expect(page.locator('#claude-linked-billing')).toBeVisible();
    await expect(page.getByRole('button', { name: connected ? 'Disconnect' : 'Link your Claude organization', exact: true })).toBeVisible();
    await expectHelp(page);
    await page.unroute('**/api/v1/claude/linked-billing');
  }
});

test('the Audiences page explains registering and managing an audience', async ({ page, request }) => {
  const owner = uniqueName('help-aud');
  await fund(request, owner);
  const name = `${owner}.localhost`, namespace = owner.replace(/[^a-z0-9-]/g, '');
  const registered = await request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name, namespace, description: 'Notes', catalog: [{ action: `${namespace}:notes:read`, description: 'Read notes' }] } });
  expect(registered.ok(), await registered.text()).toBeTruthy();
  expect((await request.patch(`/api/v1/audiences/${name}`, { headers: asLocal(owner), data: { revocation_webhook: 'http://localhost:9/hook' } })).ok()).toBeTruthy();
  await signIn(page, owner);
  await open(page, 'audiences', 'Audiences');
  await expect(page.locator(`[data-audience="${name}"]`)).toBeVisible();
  await expect(page.getByRole('button', { name: /^Send test event/ })).toBeVisible();
  await expectHelp(page);
  await expect(page.getByLabel(`Require gates for ${namespace}:notes:read`)).toHaveAccessibleDescription(/names gates/);
  // Account changes go to the same webhook, and stop with it.
  const events = page.getByLabel('Also send my account’s security changes');
  await expect(events).not.toBeChecked();
  await events.check();
  await page.locator('.webhook-form button[type="submit"]').click();
  await expect(page.getByText(`Revocation webhook for ${name} saved.`)).toBeVisible();
  // Read it back from the server; a fill before the page has rendered again would be lost.
  await page.reload();
  await expect(events).toBeChecked();
  await page.getByLabel('Revocation webhook', { exact: true }).fill('');
  await page.locator('.webhook-form button[type="submit"]').click();
  await expect(page.getByText(`Revocation webhook for ${name} removed.`)).toBeVisible();
  await expect(events).not.toBeChecked();
});

test('My circle explains each step for the protected person, a helper and an invitee', async ({ browser, page, request }) => {
  const owner = uniqueName('help-circle');
  const [early, second, late, waiting, invitee] = ['pat', 'sam', 'lee', 'kim', 'ana'].map(n => uniqueName(`help-${n}`));
  for (const account of [owner, early, second, late, invitee]) await fund(request, account);
  await signIn(page, owner);
  await open(page, 'circle', 'My circle');
  await expect(page.locator('#circle-create')).toBeVisible();
  await expectHelp(page);

  const gate = (await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'circle', label: 'My helpers', n: 1, min_wait_s: 60 } })).json()).id;
  const invite = async (member, accept = true) => {
    const made = await (await request.post(`/api/v1/circles/${gate}/invitations`, { headers: { ...asLocal(owner), 'Idempotency-Key': member }, data: { account: member, label: member } })).json();
    const token = decodeURIComponent(new URL(made.join_url).hash.slice('#circle-join/'.length));
    if (accept) expect((await request.post('/api/v1/circle-invitations/accept', { headers: asLocal(member), data: { token } })).ok()).toBe(true);
    return token;
  };
  await invite(early); await invite(second); await invite(waiting, false);

  // A draft circle: members, a waiting invitation, turn on or discard.
  await open(page, 'circle', 'My circle');
  await expect(page.getByRole('button', { name: 'Turn circle protection on', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Cancel invitation', exact: true })).toBeVisible();
  await expectHelp(page);
  await page.getByLabel('Their DBA account').fill(invitee); await page.getByLabel('Their name', { exact: true }).fill('Ana');
  await page.getByRole('button', { name: 'Make invitation link' }).click();
  const link = await page.getByLabel('Private invitation link').inputValue();
  const joinToken = decodeURIComponent(new URL(link).hash.slice('#circle-join/'.length));
  await expectHelp(page);

  // On: change protection, a member still waiting for approval power, a review and an announced change.
  expect((await request.post(`/api/v1/gates/${gate}/activate`, { headers: asLocal(owner), data: {} })).ok()).toBe(true);
  await invite(late);
  await open(page, 'circle', 'My circle');
  await expect(page.getByRole('button', { name: 'Give approval role after a day', exact: true })).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Review removing this circle', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Announce this change', exact: true })).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Announce this change', exact: true }).click();
  await expect(page.locator('#circle-pending')).toBeVisible();
  await expectHelp(page);

  // The helper and the invitee each use a browser of their own, as separate people would.
  const contexts = await Promise.all(['2001:db8::c1:1', '2001:db8::c1:2'].map(ip => browser.newContext({ extraHTTPHeaders: { 'CF-Connecting-IP': ip } })));
  try {
    // A helper: the circle they help in and its change notice.
    const helper = await contexts[0].newPage();
    await signIn(helper, early);
    await open(helper, 'circle', 'My circle');
    await expect(helper.getByRole('button', { name: 'Stop receiving', exact: true })).toBeVisible();
    await expectHelp(helper);
    // Someone invited, before they join (the link made on the page above).
    const guest = await contexts[1].newPage();
    await signIn(guest, invitee);
    await open(guest, `circle-join/${encodeURIComponent(joinToken)}`, 'Join a circle');
    await expect(guest.getByRole('button', { name: 'Join this circle', exact: true })).toBeVisible();
    await expectHelp(guest);
  } finally { await Promise.all(contexts.map(c => c.close())); }
});

test('Provider links explain every vendor field, a link card and its group sync', async ({ page, request }) => {
  const owner = uniqueName('help-links');
  await fund(request, owner);
  const made = await request.post('/api/v1/links', { headers: asLocal(owner), data: { provider: 'microsoft', name: 'Entra', kinds: ['graph'], target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } } });
  expect(made.ok(), await made.text()).toBeTruthy();
  // Verifying needs the vendor: show the link as live so its sync form appears.
  await page.route('**/api/v1/links', async route => {
    if (route.request().method() !== 'GET') return route.continue();
    const response = await route.fetch();
    const json = await response.json();
    for (const item of json.items) item.status = 'live';
    return route.fulfill({ response, json });
  });
  await signIn(page, owner);
  await open(page, 'links', 'Provider links');
  const card = page.locator('article.card').filter({ hasText: 'Entra' });
  await card.getByText('Entra group sync', { exact: true }).click();
  await expect(card.locator('textarea[name="groups"]')).toBeVisible();
  await expectHelp(page);
  for (const provider of ['google', 'microsoft', 'anthropic', 'openai', 'twilio', 'elevenlabs', 'oidc_broker']) {
    await page.locator('select[name="provider"]').selectOption(provider);
    await expectHelp(page);
  }
});

test('the GitHub page explains installing, revoking tokens and disconnecting', async ({ page }) => {
  await signIn(page, uniqueName('help-gh'));
  await open(page, 'github', 'GitHub');
  await expect(page.locator('#view')).toContainText('GitHub App is not open yet');
  await expectHelp(page);

  await page.route('**/api/v1/github/install', route => route.fulfill({ json: { authorize_url: 'https://github.com/apps/example/installations/new', account_kinds: { org: { label: 'Organization', features: ['tokens', 'team sync'] }, user: { label: 'Personal account', features: ['tokens'] } } } }));
  await page.route('**/api/v1/github/installations', route => route.fulfill({ json: { items: [
    { id: 42, account_kind: 'org', target: { login: 'acme' }, permissions: { contents: 'read', members: 'read' }, repositories: [{ full_name: 'acme/app' }], features: ['tokens', 'team sync'] },
    { id: 43, account_kind: 'user', target: { login: 'pat' }, suspended: true, permissions: { contents: 'read' }, features: ['tokens'] }
  ] } }));
  await page.route('**/api/v1/github/directory/42', route => route.fulfill({ json: { status: 'off' } }));
  await open(page, 'github', 'GitHub');
  await page.getByText('GitHub team sync', { exact: true }).click();
  await expect(page.locator('textarea[name="groups"]')).toBeVisible();
  await expectHelp(page);
});

test('Linked devices explains held credentials, home rules and invitations', async ({ page, request }) => {
  const owner = uniqueName('help-held');
  await fund(request, owner);
  await signIn(page, owner);
  await open(page, 'held', 'Linked devices');
  await expect(page.locator('#held-list')).toContainText('None of your linked devices');
  await expectHelp(page);
  const dk = `dk_${'A'.repeat(43)}`;
  await page.locator('#home-rule-form').getByRole('textbox', { name: 'Site', exact: true }).fill('hashbin.org');
  await page.getByLabel(/^Allowed devices/).fill(dk);
  await page.getByRole('button', { name: /^Save rule for/ }).click();
  await expect(page.locator('#flash')).toContainText('Saved the home rule for hashbin.org');
  await expect(page.locator('#home-rules')).toContainText(dk);
  await expectHelp(page);
  await page.locator('#invitation-form').getByRole('textbox', { name: 'Sites' }).fill('hashbin.org');
  await page.getByLabel(/^Actions/).fill('hashbin:content:write');
  await page.getByRole('button', { name: 'Make invitation', exact: true }).click();
  await expect(page.locator('#invitation-command')).toContainText('dba enroll --invitation inv_');
  await expectHelp(page);
  // A held credential (stubbed: linking needs a second account's device) shows with Give up.
  await page.route('**/api/v1/held', route => route.fulfill({ json: { items: [{ acct: 'acct_portal', cid: 'crd_X', dk, name: 'Laptop', aud: ['hashbin.org'], actions: ['hashbin:content:write'], issued_at: Date.now(), exp: Math.floor(Date.now() / 1000) + 86400 }], next_cursor: null } }));
  await open(page, 'held', 'Linked devices');
  await expect(page.locator('#held-list')).toContainText('acct_portal');
  await expect(page.getByRole('button', { name: 'Give up', exact: true })).toBeVisible();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, remove', exact: true }).click();
  await expect(page.locator('#flash')).toContainText('Removed the home rule');
});

test('Roles shows who can do what, and makes, fills and empties a role', async ({ page, request }) => {
  const owner = uniqueName('help-roles');
  await fund(request, owner);
  await signIn(page, owner);
  await open(page, 'roles', 'Roles');
  await expect(page.locator('#role-list')).toContainText('No roles yet.');
  await expectHelp(page);
  await page.locator('#role-create-form').getByLabel('Name').fill('Portal monitors');
  await page.getByRole('button', { name: 'Create role' }).click();
  await expect(page.locator('#role')).toHaveText('Portal monitors');
  await expect(page.locator('#role-members')).toContainText('No device holds this role.');
  await expectHelp(page);
  const [laptop, phone] = ['L', 'P'].map(c => `dk_${c.repeat(43)}`);
  const add = async dk => { await page.locator('#role-add-form').getByRole('textbox', { name: 'Device' }).fill(dk); await page.getByRole('button', { name: 'Add device' }).click(); };
  await add(laptop);
  await expect(page.locator('#role-members')).toContainText(laptop);
  await expect(page.getByRole('button', { name: 'Add device' })).toHaveAccessibleDescription(/The role is full \(1 of 1\)/);
  await expectHelp(page);
  await add(phone);
  await expect(page.locator('#role-result')).toContainText('remove one first');
  await page.getByRole('button', { name: 'Remove', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, remove', exact: true }).click();
  await expect(page.locator('#role-members')).toContainText('No device holds this role.');
  await page.getByRole('button', { name: 'Delete role' }).click();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Yes, delete role' }).click();
  await expect(page.locator('#role-list')).toContainText('No roles yet.');
});

test('Workload trust explains every source, one policy and removing it', async ({ page, request }) => {
  const owner = uniqueName('help-workload');
  await fund(request, owner);
  await signIn(page, owner);
  await page.goto('/app.html#workload');
  const form = page.locator('#trust-policy-form');
  for (const source of ['google', 'google_agent', 'github']) {
    await form.getByLabel('Trusts').selectOption(source);
    await expect(form.locator('fieldset[data-source]:visible')).toHaveCount(1);
    await expectHelp(page);
  }
  // The fields of the sources not chosen are required too: hidden, they must not hold the form back.
  await form.getByLabel('Name', { exact: true }).fill('Publish from main');
  await form.getByLabel('Repository id').fill('712345678');
  await form.getByLabel('Owner id').fill('1234567');
  await form.getByRole('button', { name: 'Add trust policy' }).click();
  await expect(page.locator('#trust-policy')).toHaveText('Publish from main');
  await expect(page.locator('#flash')).toContainText('Added Publish from main');
  await page.getByRole('button', { name: 'Remove policy' }).click();
  await expectHelp(page);
  await page.getByRole('button', { name: 'Yes, remove policy' }).click();
  await expect(page.locator('#flash')).toContainText('Removed Publish from main');
  await expect(page.locator('#trust-policies')).toContainText('No trust policies');
});

test('Places and hours explains its forms and one list of each kind', async ({ page, request }) => {
  const owner = uniqueName('help-places');
  await fund(request, owner);
  await signIn(page, owner);
  await page.goto('/app.html#lists');
  await expect(page.locator('#hours-list-form')).toBeVisible();
  await expectHelp(page);
  for (const [kind, line, button] of [['area', '38.627, -90.199, 500', 'Create area list'], ['hours', 'mon-fri 09:00-17:00', 'Create hours list']]) {
    await page.goto('/app.html#lists');
    const form = page.locator(`#${kind}-list-form`);
    await form.getByLabel('Name').fill(`My ${kind}`);
    await form.locator('textarea').fill(line);
    await form.getByRole('button', { name: button }).click();
    await expect(page.locator('#named-list')).toHaveText(`My ${kind}`);
    await expect(page.locator('#flash')).toContainText(`Created My ${kind}`);
    await expect(page.locator('#named-list-form textarea')).toHaveValue(line);
    await expectHelp(page);
  }
});

import { test, expect } from './test.js';
import { separateVisitors, signIn, fund, uniqueName, enrollViaApi, asLocal, ORIGIN, sendsEmail } from './helpers.js';
import { createProof } from '../../packages/verify/src/index.js';
import { expectHelp } from './help-check.js';
import { makeRoot, signedChain } from '../../test-utils/ca.js';

separateVisitors();

test('local sign-in, development deposit, and the account page', async ({ page }) => {
  const owner = uniqueName('local');
  await signIn(page, owner);
  await expect(page.locator('#balance')).toHaveText('Balance $0.00');
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.locator('#account-id')).toHaveText(owner);
  await page.getByLabel('Development credit (USD)').fill('2.5');
  await page.getByRole('button', { name: 'Add development credit' }).click();
  await expect(page.locator('#balance')).toHaveText('Balance $2.50');
  // Signed in survives a reload (localStorage).
  await page.reload();
  await expect(page.locator('#account-balance')).toContainText('2,500,000 µ$');
  // Budget guards: saved through the API, refused when out of range.
  await expect(page.getByLabel('Credentials issued per day (UTC)')).toHaveValue('500');
  await page.getByLabel('Credentials issued per day (UTC)').fill('20');
  await page.getByLabel(/Renewals per credential per month/).fill('40');
  await page.getByRole('button', { name: 'Save limits' }).click();
  await expect(page.locator('#view')).toContainText('Saved.');
  const settings = await (await page.request.get('/api/v1/account/settings', { headers: { Authorization: `LocalDev ${owner}` } })).json();
  expect(settings).toMatchObject({ max_issues_per_day: 20, max_renewals_per_credential_per_month: 40 });
  // Deposits are kept in tally; the ledger here lists charges and says where deposits are.
  await page.getByRole('link', { name: 'Transactions', exact: true }).click();
  await expect(page.locator('#ledger-note')).toContainText('Deposits, transfers and refunds are in');
});

test('security emails: the address and the level picker', async ({ page }) => {
  const owner = uniqueName('mail');
  // The local server sends no email and its accounts have no address, so pretend both here; the
  // setting itself is saved by the real API.
  await sendsEmail(page);
  await page.route('**/api/v1/account', async route => { const r = await route.fetch(); await route.fulfill({ response: r, json: { ...(await r.json()), security_email_address: 'owner@example.com' } }); });
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Account', exact: true }).click();
  await expect(page.locator('#security-email-address')).toHaveText('owner@example.com');
  await expect(page.getByLabel('Security emails')).toHaveValue('all');
  await page.getByLabel('Security emails').selectOption('sensitive');
  await page.locator('#email-form').getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('#view')).toContainText('Saved.');
  const settings = await (await page.request.get('/api/v1/account/settings', { headers: { Authorization: `LocalDev ${owner}` } })).json();
  expect(settings.security_email).toBe('sensitive');
});

test('devices, API keys, audiences and the panic button', async ({ page, request }) => {
  const owner = uniqueName('panel');
  await fund(request, owner);
  const first = await enrollViaApi(request, owner, { name: 'Laptop <b>bold</b>' });
  await enrollViaApi(request, owner, { name: 'Phone' });
  await signIn(page, owner);
  // Device names are text, never markup.
  await expect(page.getByRole('link', { name: 'Laptop <b>bold</b>' })).toBeVisible();
  await page.getByRole('link', { name: 'Devices', exact: true }).click();
  await expect(page.locator('#view table')).toContainText(first.device_id);

  // Export: every credential, as CSV and as JSON, with names kept as data.
  await page.getByRole('link', { name: 'Credentials', exact: true }).click();
  const [csvDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export CSV' }).click()]);
  expect(csvDownload.suggestedFilename()).toMatch(/^credentials-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv = await new Response(await csvDownload.createReadStream()).text();
  expect(csv.split('\r\n')).toHaveLength(4);
  expect(csv).toContain(first.cid);
  expect(csv).toContain('Laptop <b>bold</b>');
  const [jsonDownload] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Export JSON' }).click()]);
  const exported = JSON.parse(await new Response(await jsonDownload.createReadStream()).text());
  expect(exported).toMatchObject({ account: owner, count: 2 });
  expect(exported.items.some(c => 'jws' in c)).toBe(false);

  await page.getByRole('link', { name: 'API keys', exact: true }).click();
  await page.getByLabel('Name', { exact: true }).fill('ci reader');
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#key-secret')).toContainText('dbak_');
  const secret = await page.locator('#key-secret').textContent();
  const read = await request.get('/api/v1/credentials', { headers: { Authorization: `ApiKey ${secret}` } });
  expect(read.status()).toBe(200);

  // Agent keys (B17 VX9): created on the same page, shown once, usable only at the gateway.
  await page.getByLabel('Agent key name').fill('managed agent');
  await page.getByRole('button', { name: /^Create agent key for/ }).click();
  await expect(page.locator('#agent-key-secret')).toContainText('dbag_');
  const agentKey = await page.locator('#agent-key-secret').textContent();
  expect((await request.get('/api/v1/credentials', { headers: { Authorization: `Bearer ${agentKey}` } })).status()).toBe(401);
  await expect(page.locator('#view')).toContainText('hashbin:balance:read');
  // Hold the refreshed key list: a completion notice must not expose controls from the old
  // view which will disappear underneath the user's next confirmation click.
  let reloading = false, finishReload;
  const reloadAllowed = new Promise(resolve => { finishReload = resolve; });
  const waitForReload = async route => {
    if (route.request().method() === 'GET') { reloading = true; await reloadAllowed; }
    await route.continue();
  };
  await page.route('**/api/v1/agent-keys', waitForReload);
  try {
    await page.getByRole('button', { name: /^Renew/ }).click();
    await expect.poll(() => reloading).toBe(true);
    await expect(page.getByRole('button', { name: 'Revoke' }).last()).toBeDisabled();
    await expect(page.locator('#flash')).not.toContainText('Renewed managed agent');
  } finally { finishReload(); }
  await expect(page.locator('#flash')).toContainText('Renewed managed agent');
  await page.unroute('**/api/v1/agent-keys', waitForReload);
  await page.getByRole('button', { name: 'Revoke' }).last().click();
  await page.getByRole('button', { name: 'Yes, revoke' }).click();
  await expect(page.locator('#flash')).toContainText('Revoked managed agent');
  // The revoked key's row shows a badge instead of its buttons once the page has re-rendered (the
  // word alone is not enough: site action descriptions on the page say "revoked" too).
  await expect(page.getByRole('button', { name: /^Renew/ })).toHaveCount(0);
  await expect(page.locator('#view .badge-revoked')).toBeVisible();

  // Registered clients (B17 VX6): a confidential client for a product, its secret shown once.
  await page.getByLabel('Product').selectOption('teams-developer-portal');
  await expect(page.getByLabel('Redirect URLs')).toHaveValue('https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect');
  await page.getByLabel('Name shown on the consent screen').fill('Teams <i>agent</i>');
  await page.getByRole('button', { name: 'Register client' }).click();
  await expect(page.locator('#oauth-client-secret')).toContainText('dbacs_');
  await expect(page.locator('#view')).toContainText('Teams <i>agent</i>');
  await expect(page.locator('#view')).toContainText('not connected by you');
  await page.getByLabel('Product').selectOption('copilot-studio');
  await page.getByLabel('Redirect URLs').fill('https://example.com/redirect/x');
  await page.getByRole('button', { name: 'Register client' }).click();
  await expect(page.locator('#new-oauth-client')).toContainText('not a Copilot Studio (manual) redirect');
  // A Power Platform connector names its server, since Power Platform sends no resource.
  await page.getByLabel('Product').selectOption('power-platform');
  await page.getByLabel('Redirect URLs').fill('https://global.consent.azure-apim.net/redirect/shared-dba-5f2e');
  await page.getByLabel('Connects to').selectOption({ label: 'Every site, through the gateway' });
  await page.getByLabel('Name shown on the consent screen').fill('Flows');
  await page.getByRole('button', { name: 'Register client' }).click();
  await expect(page.locator('#new-oauth-client')).toContainText('/mcp/all (the client');
  await expect(page.locator('#view')).toContainText(`for ${ORIGIN}/mcp/all`);
  await page.getByRole('button', { name: 'Forget' }).first().click();
  await page.getByRole('button', { name: 'Yes, forget' }).click();
  await expect(page.locator('#flash')).toContainText('Forgot Flows');
  // The flash shows before the list re-renders; wait for the old confirmation to go.
  await expect(page.getByRole('button', { name: 'Yes, forget' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Forget', exact: true }).click();
  await page.getByRole('button', { name: 'Yes, forget' }).click();
  await expect(page.locator('#flash')).toContainText('Forgot Teams <i>agent</i>');

  await page.getByRole('link', { name: 'Audiences', exact: true }).click();
  await expect(page.locator('#view')).toContainText('cronly.org');
  await expect(page.locator('#view')).toContainText('You have not registered an audience.');
  // Nothing answers there, so one-click setup opens the form for sites without a setup file.
  await page.locator('#audience-setup-form').getByLabel('Domain name').fill(`http://${owner}.localhost/`);
  await page.getByRole('button', { name: 'Register', exact: true }).click();
  await expect(page.locator('#audience-setup-result')).toContainText('You can enter its details below instead');
  await expect(page.locator('#audience-form').getByLabel('Domain name')).toHaveValue(`${owner}.localhost`);
  await page.getByLabel('Action namespace').fill(owner.replace(/[^a-z0-9-]/g, ''));
  await page.getByLabel(/Action catalog/).fill(`${owner}:notes:read Read notes`);
  await page.getByRole('button', { name: /^Register for/ }).click();
  await expect(page.locator('#flash')).toContainText(`Registered ${owner}.localhost`);
  await expect(page.locator('#view')).toContainText('Read notes');
  await expect(page.locator('.audience-usage')).toContainText('Online decisions');
  await expect(page.locator('.audience-usage tbody tr')).toHaveCount(1);
  // Revocation webhook (B1): nothing listens on port 9, so the test event is reported undelivered.
  await page.getByLabel(/Revocation webhook/).fill('http://localhost:9/hook');
  await page.locator('.webhook-form').getByRole('button', { name: /^Save for/ }).click();
  await expect(page.locator('#flash')).toContainText(`Revocation webhook for ${owner}.localhost saved.`);
  await expect(page.getByLabel(/Revocation webhook/)).toHaveValue('http://localhost:9/hook');
  await page.getByRole('button', { name: /^Send test event/ }).click();
  await expect(page.locator('.webhook-form')).toContainText('Not delivered');
  // Who may issue credentials for the site (DP1): this account and one other.
  await page.getByLabel('Issued by').selectOption('list');
  await page.getByLabel('Other accounts').fill('acct_colleague');
  await page.locator('.grantors-form').getByRole('button', { name: /^Save for/ }).click();
  await expect(page.locator('#flash')).toContainText(`Saved who may issue credentials for ${owner}.localhost.`);
  await expect(page.getByLabel('Issued by')).toHaveValue('list');
  expect((await (await request.get(`/api/v1/audiences/${owner}.localhost`)).json()).grantable_by).toEqual(['acct_colleague']);
  // Gate policies (B7): require security-key or TOTP gates for an action, and no allow by timeout on sign-in.
  await page.getByText('Gate policies').click();
  await page.getByLabel(`Require gates for ${owner}:notes:read`).check();
  await page.getByLabel(`Gate kinds for ${owner}:notes:read`).fill('totp, webauthn');
  await page.getByLabel('Refuse allow by timeout for Signing in (OpenID Connect)').check();
  await page.locator('.gate-policies').getByRole('button', { name: /^Save for/ }).click();
  await expect(page.locator('#flash')).toContainText(`Gate policies for ${owner}.localhost saved.`);
  await expect(page.locator('#view')).toContainText('gates required (totp, webauthn)');
  await expect(page.locator('#view')).toContainText('Signing in: no allow by timeout');
  const audience = await (await request.get(`/api/v1/audiences/${owner}.localhost`)).json();
  expect(audience.catalog[0].gates).toEqual({ require: true, kinds: ['totp', 'webauthn'] });
  expect(audience.sign_in_gates).toEqual({ fail_open: false });
  // What the site is: another action, which leaves the gates of the first alone.
  await page.getByText('Description, actions and redirect URIs').click();
  const record = page.locator('.site-record-form');
  await record.getByLabel('Action catalog').fill(`${owner}:notes:read Read notes\n${owner}:notes:write Write notes`);
  await record.getByRole('button', { name: /^Save for/ }).click();
  await expect(page.locator('#flash')).toContainText(`Saved the details of ${owner}.localhost.`);
  await expect(page.locator('#view')).toContainText('Write notes');
  expect((await (await request.get(`/api/v1/audiences/${owner}.localhost`)).json()).catalog.map(entry => entry.gates)).toEqual([{ require: true, kinds: ['totp', 'webauthn'] }, undefined]);
  // Two separate approvals of one action, with help on every field.
  await page.getByText('Gate policies').click();
  await page.getByRole('button', { name: `Several approvals: ${owner}:notes:write` }).click();
  await expectHelp(page);

  await page.getByRole('link', { name: 'Revoke everything' }).click();
  const button = page.locator('#panic-button');
  await expect(button).toBeDisabled();
  await page.getByLabel('Type revoke-all to confirm').fill('revoke-all');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.locator('#view')).toContainText('Revoked 2 credentials');
  const list = await (await request.get('/api/v1/credentials', { headers: asLocal(owner) })).json();
  expect(list.items.every(c => c.state === 'revoked')).toBe(true);
});

test('step-up approvals appear in the dashboard and approving lets the next use through', async ({ page, request }) => {
  const owner = uniqueName('stepper');
  await fund(request, owner);
  // hashbin.org belongs to the local "operator" account, which asks for online decisions.
  await fund(request, 'operator');
  const key = await (await request.post('/api/v1/keys', { headers: asLocal('operator'), data: { name: 'hashbin verifier', scopes: ['authorize'] } })).json();
  const issued = await enrollViaApi(request, owner, { name: 'Release bot', grants: [{ actions: ['hashbin:content:delete'], require: { step_up: true } }] });
  const ask = async () => {
    const url = 'https://hashbin.org/api/content/abc';
    const proof = await createProof({ ...issued.device, method: 'DELETE', url, credential: issued.credential });
    return (await request.post('/api/v1/authorize', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { credential: issued.credential, proof, request: { method: 'DELETE', url }, audience: 'hashbin.org', action: 'hashbin:content:delete', resource: 'abc' } })).json();
  };
  expect((await ask()).code).toBe('step_up_required');
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Approvals', exact: true }).click();
  await expect(page.locator('#approval-list')).toContainText('Release bot');
  await expect(page.locator('#approval-list')).toContainText('hashbin:content:delete');
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#flash')).toContainText('Approved for the next use');
  expect((await ask()).allow).toBe(true);
  // The decision log shows on the credential page.
  await page.goto(`/app.html#credential/${issued.cid}`);
  await expect(page.locator('#view')).toContainText('step_up_required');
});

test('address lists: a list for a site the account owns (audience list, plan §4)', async ({ page }) => {
  const owner = uniqueName('audlists');
  await fund(page.request, owner);
  const namespace = `al${crypto.randomUUID().slice(0, 6).replace(/-/g, '')}`;
  const site = `localhost:${20000 + Math.floor(Math.random() * 20000)}`;
  const registered = await page.request.post('/api/v1/audiences', { headers: asLocal(owner), data: { name: site, namespace, catalog: [{ action: `${namespace}:read`, description: 'Read things.' }] } });
  expect(registered.ok()).toBeTruthy();
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Address lists', exact: true }).click();
  await page.getByLabel('Name').fill('Partner offices');
  await page.getByLabel(/^Address ranges/).fill('203.0.113.0/24');
  await page.getByLabel(/^Belongs to/).selectOption(site);
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.locator('#list-audience')).toContainText(`Belongs to ${site}`);
  await expect(page.locator('#list-audience')).toContainText(`${namespace}:…`);
  const audience = await (await page.request.get(`/api/v1/audiences/${encodeURIComponent(site)}`)).json();
  expect(audience.address_lists.map(l => l.name)).toEqual(['Partner offices']);
  await page.getByRole('link', { name: '← Address lists' }).click();
  await expect(page.locator('#address-lists')).toContainText(site);
});

test('address lists: create, see the credentials naming one, change and delete it (task B10 N9)', async ({ page }) => {
  const owner = uniqueName('lists');
  await fund(page.request, owner);
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Address lists', exact: true }).click();
  await expect(page.locator('#view')).toContainText('No address lists yet.');
  await page.getByLabel('Name').fill('Office');
  await page.getByLabel(/^Address ranges/).fill('203.0.113.0/24 # main office\n198.51.100.0/24');
  await page.getByRole('button', { name: 'Create list' }).click();
  await expect(page.locator('#address-list')).toHaveText('Office');
  await expect(page.locator('#list-used-by')).toContainText('No live credential names this list.');
  const list = await (await page.request.get('/api/v1/address-lists', { headers: asLocal(owner) })).json();
  const { id, uri } = list.items[0];
  expect(list.items[0].count).toBe(2);
  const enrolled = await enrollViaApi(page.request, owner, { grants: [{ actions: ['hashbin:content:write'], net: { client: { addresses: { lists: [{ id, uri }] } } } }] });
  await page.reload();
  await expect(page.locator('#list-used-by')).toContainText('1 live credential names this list');
  await expect(page.locator('#list-used-by')).toContainText(enrolled.cid);
  await page.getByLabel(/^Address ranges/).fill('192.0.2.0/24');
  await page.getByRole('button', { name: 'Save ranges' }).click();
  await expect(page.locator('#flash')).toContainText('Saved Office: 1 ranges, version 2');
  await page.getByRole('button', { name: 'Delete list' }).click();
  await expect(page.locator('#view')).toContainText('1 live credential(s) named above stop working through it.');
  await page.getByRole('button', { name: 'Yes, delete list' }).click();
  await expect(page.locator('#view')).toContainText('No address lists yet.');
});

test('certificate authorities: create one, upload its signed chain, delete it (task B6)', async ({ page }) => {
  const owner = uniqueName('cas');
  await fund(page.request, owner);
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Certificate authorities', exact: true }).click();
  await expect(page.locator('#view')).toContainText('No certificate authorities yet.');
  await page.getByLabel(/^Label/).fill('Fleet devices');
  await page.getByLabel(/^Only for sites/).fill('hashbin.org');
  await page.getByRole('button', { name: 'Create certificate authority' }).click();
  await expect(page.locator('#ca-title')).toHaveText('Fleet devices');
  await expect(page.locator('#view')).toContainText('Waiting for its signed certificate');
  await expect(page.locator('#download-csr')).toHaveAttribute('download', /^ca_[0-9A-Z]{26}\.csr$/);
  const [ca] = (await (await page.request.get('/api/v1/cas', { headers: asLocal(owner) })).json()).items;
  await page.getByLabel(/^Signed chain/).fill((await makeRoot()).pem);
  await page.getByRole('button', { name: 'Upload chain' }).click();
  await expect(page.locator('#ca-upload-result')).toContainText('the first certificate is not for this CA');
  await page.getByLabel(/^Signed chain/).fill(await signedChain(await makeRoot(), ca));
  await page.getByRole('button', { name: 'Upload chain' }).click();
  await expect(page.locator('#flash')).toContainText('Fleet devices is active until');
  await expect(page.locator('#ca-chain')).toContainText('CN=Example Fleet Root');
  await expect(page.locator('#view')).toContainText(`dba certificate --ca ${ca.id}`);
  await page.getByRole('button', { name: 'Delete certificate authority' }).click();
  await page.getByRole('button', { name: /^Yes, delete/ }).click();
  await expect(page.locator('#view')).toContainText('No certificate authorities yet.');
});

test('the dashboard network rule: set it, get shut out, and come back with a recovery code', async ({ page }) => {
  const owner = uniqueName('dashnet');
  await signIn(page, owner);
  const headers = { Authorization: `LocalDev ${owner}` };
  const { codes } = await (await page.request.post('/api/v1/settings/recovery-codes', { headers, data: {} })).json();
  await page.getByRole('link', { name: 'Gates', exact: true }).click();
  const address = (await page.locator('#dashboard-net-address').textContent()).trim();
  expect(address).not.toBe('');
  // A rule that leaves this address out asks first; accepting it shuts this browser out.
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#dashboard-net-form').getByLabel('Address ranges').fill('192.0.2.0/24');
  await page.getByRole('button', { name: 'Save dashboard networks' }).click();
  await expect(page.locator('#view')).toContainText('Not from this network');
  await expect(page.locator('#net-lock-address')).toHaveText(address);
  await page.getByLabel('Recovery code').fill(codes[0]);
  await page.getByRole('button', { name: 'Use recovery code' }).click();
  await expect(page.locator('#flash')).toContainText('Opened for an hour');
  await page.getByRole('link', { name: 'Gates', exact: true }).click();
  await expect(page.locator('#view')).toContainText('outside the rule (a recovery code let you in)');
  await expect(page.locator('#dashboard-net-denials')).toContainText(address);
  await page.getByRole('button', { name: 'Remove the rule' }).click();
  await expect(page.locator('#flash')).toContainText('Removed the dashboard network rule');
  await expect(page.locator('#view')).toContainText('No rule is set');
});

test('sign-in rules: set one per site with a round-trip limit, tighten it and remove it (net-followups)', async ({ page }) => {
  const owner = uniqueName('signnet');
  await signIn(page, owner);
  await page.getByRole('link', { name: 'Gates', exact: true }).click();
  await expect(page.locator('#view')).toContainText('No sign-in rules: sign-ins work from anywhere.');
  const form = page.locator('#sign-in-net-form');
  await form.getByLabel(/^Site/).fill('cronly.org');
  await form.getByLabel(/^Address ranges/).fill('203.0.113.0/24');
  await form.getByLabel(/^Round trip at most/).fill('300');
  await form.getByLabel('Samples').selectOption('2');
  await form.getByRole('button', { name: 'Save sign-in rule' }).click();
  await expect(page.locator('#flash')).toContainText('sign-ins to cronly.org now follow this rule');
  await expect(page.locator('#sign-in-net-rules')).toContainText('within 300 ms (2 samples)');
  const saved = await (await page.request.get('/api/v1/settings/sign-in-gates', { headers: { Authorization: `LocalDev ${owner}` } })).json();
  expect(saved.net.audiences['cronly.org']).toEqual({ client: { addresses: { cidrs: ['203.0.113.0/24'] }, latency: { max_rtt_ms: 300, samples: 2 } } });
  // A default rule beside it, latency only.
  await form.getByLabel(/^Round trip at most/).fill('500');
  await form.getByRole('button', { name: 'Save sign-in rule' }).click();
  await expect(page.locator('#sign-in-net-rules')).toContainText('Every site without its own rule');
  await page.locator('#sign-in-net-rules tr', { hasText: 'cronly.org' }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.locator('#flash')).toContainText('Removed the sign-in rule for cronly.org');
  await expect(page.locator('#sign-in-net-rules')).not.toContainText('cronly.org');
});

test('an API key can be limited to one of the account\'s sites', async ({ page }) => {
  await signIn(page, 'operator');
  await page.goto('/app.html#keys');
  const name = uniqueName('site-key');
  await page.getByLabel('Name', { exact: true }).first().fill(name);
  await page.getByLabel('Only for these sites (optional)').fill('hashbin.org');
  // The scope ticked at first reaches the whole account, so it is refused with the limit.
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#new-key')).toContainText('credentials:read would reach the whole account');
  await page.locator('#key-form input[value="credentials:read"]').uncheck();
  await page.locator('#key-form input[value="authorize"]').check();
  await page.getByRole('button', { name: 'Create key' }).click();
  await expect(page.locator('#key-secret')).toHaveText(/^dbak_/);
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText('Works only for hashbin.org');
});

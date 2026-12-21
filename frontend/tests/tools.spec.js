import { test, expect } from '@playwright/test';
import { generateKeyPair, exportPublicJwk, sealingKey, openSealed } from '../../packages/verify/src/index.js';
import { separateVisitors, fund, uniqueName, enrollViaApi, signIn, asLocal, sendSigned } from './helpers.js';

separateVisitors();

test('the inspector decodes a credential locally and checks it with the server', async ({ page, request }) => {
  const owner = uniqueName('inspect');
  await fund(request, owner);
  const issued = await enrollViaApi(request, owner, { name: 'Office printer', grants: [{ actions: ['hashbin:uploads:read'], when: { tz: 'America/Chicago', windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri'], from: '08:00', to: '18:00' }] } }] });
  await page.goto('/tools/inspector.html');
  await page.getByLabel('Credential or access token').fill(issued.credential);
  await expect(page.locator('#decoded-payload')).toContainText(issued.cid);
  await expect(page.locator('#decoded-header')).toContainText('dba-device+jwt');
  await expect(page.locator('#grant-descriptions')).toContainText('weekdays 08:00–18:00 (America/Chicago time)');
  await expect(page.locator('#validity')).toContainText('within its validity window');
  await expect(page.locator('#server-check')).toContainText('verifies with the issuer\'s key');
  await expect(page.locator('#server-check')).toContainText('not revoked');

  // Tampering breaks the signature; garbage is reported, not rendered.
  const [h, p, s] = issued.credential.split('.');
  const payload = JSON.parse(Buffer.from(p, 'base64url').toString());
  payload.grants[0].actions = ['hashbin:<img src=x onerror=alert(1)>'];
  await page.getByLabel('Credential or access token').fill(`${h}.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.${s}`);
  await expect(page.locator('#server-check')).toContainText('does not verify');
  await expect(page.locator('#grant-descriptions')).toContainText('<img src=x onerror=alert(1)>');
  expect(await page.locator('#grant-descriptions img').count()).toBe(0);
  await page.getByLabel('Credential or access token').fill('not a credential');
  await expect(page.locator('#local-result')).toContainText('not a compact JWS');
});

test('the playground allows inside a time window and denies outside it', async ({ page }) => {
  await page.goto('/tools/playground.html');
  await page.getByRole('button', { name: 'Office hours in Chicago' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await expect(page.locator('#time-note')).toContainText('Wednesday');
  // Saturday 10:00 in Chicago: outside the weekday window.
  await page.getByLabel('Date and time').fill('2026-11-21T10:00');
  await expect(page.locator('#verdict')).toHaveText('Deny');
  await expect(page.locator('#grant-results')).toContainText('outside_time_window');
  // Wednesday 19:30 is after hours.
  await page.getByLabel('Date and time').fill('2026-11-18T19:30');
  await expect(page.locator('#verdict')).toHaveText('Deny');
  // An action the grant does not name.
  await page.getByLabel('Date and time').fill('2026-11-18T09:00');
  await page.getByLabel('Action').fill('hashbin:content:delete');
  await expect(page.locator('#grant-results')).toContainText('action_not_granted');
});

test('the playground simulates a confirmation: current, expired, missing (task B7 G9)', async ({ page }) => {
  await page.goto('/tools/playground.html');
  await page.getByRole('button', { name: 'Works only while confirmed by a phone' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('Confirmed (minutes before the clock)').fill(String(25 * 60));
  await expect(page.locator('#grant-results')).toContainText('confirmation_expired');
  await page.getByLabel('The device sends a confirmation').uncheck();
  await expect(page.locator('#grant-results')).toContainText('confirmation_required');
  await expect(page.locator('#grant-results')).toContainText('sent none');
});

test('the playground explains online-only grants and network rules', async ({ page }) => {
  await page.goto('/tools/playground.html');
  await page.getByRole('button', { name: /^Agent/ }).click();
  await expect(page.locator('#verdict')).toHaveText('Deny');
  await expect(page.locator('#verdict-panel')).toContainText('ask online');
  await page.getByLabel(/Evaluate online/).check();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByRole('button', { name: 'US only, from the office network' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('IP', { exact: true }).fill('198.51.100.1');
  await expect(page.locator('#grant-results')).toContainText('network_not_allowed');
});

test('the playground takes a round trip, address lists and DNS answers (task B10 N9)', async ({ page }) => {
  await page.goto('/tools/playground.html');
  await page.getByRole('button', { name: 'Office list or VPN, within 40 ms' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('Round trip (ms)').fill('55');
  await expect(page.locator('#grant-results')).toContainText('rtt_exceeded');
  await page.getByLabel('Round trip (ms)').fill('');
  await expect(page.locator('#grant-results')).toContainText('rtt_required');
  await page.getByLabel('Round trip (ms)').fill('12');
  await page.getByLabel('IP', { exact: true }).fill('198.51.100.4');
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('DNS answers, one per line').fill('');
  await expect(page.locator('#grant-results')).toContainText('address_not_allowed');
  // Routes: the relays a verifier found in valid hops, and the address before the first one.
  await page.getByRole('button', { name: 'Only through the office gateway' }).click();
  await expect(page.locator('#verdict')).toHaveText('Allow');
  await page.getByLabel('Origin address').fill('203.0.113.1');
  await expect(page.locator('#grant-results')).toContainText('address_not_allowed');
  await page.getByLabel('Relays it came through').fill('');
  await expect(page.locator('#grant-results')).toContainText('route_required');
  await page.getByLabel('Relays it came through').fill('dev_OTHERRELAY01');
  await expect(page.locator('#grant-results')).toContainText('route_relay_not_allowed');
});

test('the grant builder produces valid JSON, a CLI command and an SDK snippet', async ({ page }) => {
  await page.goto('/tools/builder.html');
  await page.getByLabel(/hashbin:content:write/).check();
  await expect(page.locator('#validation')).toContainText('Valid grant');
  await page.getByLabel('Location source').selectOption('network');
  await page.getByLabel(/Countries/).fill('US, CA');
  await page.getByLabel('Spend cap (USD / month)').fill('3');
  await page.getByLabel('Output tokens per model call').fill('1024');
  await page.getByLabel(/Model payers/).fill('linked, link');
  await page.getByLabel(/Pinned provider links/).fill('lnk_0123456789ABCDEF');
  await page.getByLabel(/Allowed model tools/).fill('function:calc, web_search');
  await page.getByLabel(/owner approves each use/).check();
  await page.getByLabel('Key attestation').selectOption('strongbox');
  const grant = JSON.parse(await page.locator('#grant-json').textContent());
  expect(grant).toEqual({ actions: ['hashbin:content:write'], where: { source: 'network', countries: ['US', 'CA'] }, limits: { spend_usd_per_month: 3, max_output_tokens: 1024, payers: ['linked', 'link'], links: ['lnk_0123456789ABCDEF'], tools: ['function:calc', 'web_search'] }, require: { step_up: true, attestation: 'strongbox' } });
  await expect(page.locator('#english')).toContainText('only from US or CA');
  await expect(page.locator('#english')).toContainText('only with a key attested to be in a StrongBox secure element');
  await expect(page.locator('#english')).toContainText('at most 1024 output tokens per model call');
  await expect(page.locator('#english')).toContainText('paying via linked, then link');
  await expect(page.locator('#english')).toContainText('only through provider link lnk_0123456789ABCDEF');
  await expect(page.locator('#english')).toContainText('allowing only tools function:calc or web_search');
  await expect(page.locator('#cli-command')).toContainText('dba enroll --aud hashbin.org --grant');
  await expect(page.locator('#sdk-snippet')).toContainText("aud: [\"hashbin.org\"]");
  await expect(page.locator('#cli-command')).toContainText('"max_output_tokens":1024');
  await expect(page.locator('#sdk-snippet')).toContainText('"max_output_tokens":1024');
  await page.getByLabel('Output tokens per model call').fill('64001');
  await expect(page.locator('#problems')).toContainText('max_output_tokens must be an integer from 1 to 64,000');
  await page.getByLabel('Output tokens per model call').fill('');
  await expect(page.locator('#validation')).toContainText('Valid grant');
  // Clearing the output limit drops only that limit; the payers, links and tools set above stay.
  expect(JSON.parse(await page.locator('#grant-json').textContent()).limits).toEqual({ spend_usd_per_month: 3, payers: ['linked', 'link'], links: ['lnk_0123456789ABCDEF'], tools: ['function:calc', 'web_search'] });
  await page.getByLabel(/Countries/).fill('usa');
  await expect(page.locator('#problems')).toContainText('ISO 3166-1');
});

test('the grant builder writes net rules and warns when signing leaves no network budget (task B10 N9)', async ({ page }) => {
  await page.goto('/tools/builder.html');
  await page.getByLabel(/hashbin:content:write/).check();
  await page.getByLabel(/^Address ranges/).fill('203.0.113.0/24');
  await page.getByLabel(/^Address lists/).fill('adl_0123456789ABCDEFGHJKMNPQRS');
  await page.getByLabel(/^Host names/).fill('VPN.example.com');
  await page.getByLabel('Longest round trip (ms)').fill('40');
  await page.getByLabel('Samples').fill('3');
  const grant = JSON.parse(await page.locator('#grant-json').textContent());
  expect(grant.net).toEqual({ client: { addresses: { cidrs: ['203.0.113.0/24'], lists: [{ id: 'adl_0123456789ABCDEFGHJKMNPQRS', uri: expect.stringMatching(/\/status\/v1\/addresses\/adl_0123456789ABCDEFGHJKMNPQRS$/) }], dns: { names: ['vpn.example.com'] } }, latency: { max_rtt_ms: 40, samples: 3 } } });
  await expect(page.locator('#english')).toContainText('within 40 ms');
  await page.getByRole('button', { name: /Measure this browser/ }).click();
  await expect(page.locator('#signing-time')).toContainText('ms per signature');
  await expect(page.locator('#rtt-budget')).toBeEmpty();
  await page.getByLabel('Longest round trip (ms)').fill('1');
  await expect(page.locator('#rtt-budget')).toContainText('left for the network after signing');
});

test('the grant builder warns about areas that pinpoint a place and coarsens them', async ({ page }) => {
  await page.goto('/tools/builder.html');
  await page.getByLabel(/hashbin:content:write/).check();
  await page.getByLabel('Location source').selectOption('device');
  await page.getByRole('button', { name: 'Add a circular area' }).click();
  await page.getByLabel('Latitude').fill('38.627123');
  await page.getByLabel('Longitude').fill('-90.199456');
  await page.getByLabel('Radius (m)').fill('150');
  await expect(page.locator('#area-privacy')).toContainText('pinpoints a place');
  await page.getByRole('button', { name: /Use coarse areas/ }).click();
  await expect(page.locator('#area-privacy')).toBeEmpty();
  const grant = JSON.parse(await page.locator('#grant-json').textContent());
  expect(grant.where).toEqual({ source: 'device', areas: [{ lat: 38.63, lon: -90.2, radius_m: 1000 }] });
});

test('the request signer shows the DPoP headers for a request', async ({ page }) => {
  await page.goto('/tools/signer.html');
  await expect(page.locator('#jkt')).not.toBeEmpty();
  await page.getByLabel('URL').fill('https://example.com/api/things?x=1');
  await page.getByLabel('Method').selectOption('DELETE');
  await page.getByRole('button', { name: 'Sign request' }).click();
  await expect(page.locator('#headers')).toContainText('DPoP: ey');
  await expect(page.locator('#proof-payload')).toContainText('"htm": "DELETE"');
  await expect(page.locator('#proof-payload')).toContainText('"htu": "https://example.com/api/things"');
  await expect(page.locator('#curl')).toContainText("curl -X DELETE -H 'DPoP: ");
});

test('the API explorer calls endpoints as the dashboard user, anonymously, and with an API key', async ({ page, request }) => {
  const owner = uniqueName('explore');
  await fund(request, owner);
  await signIn(page, owner);
  await page.goto('/tools/explorer.html');
  await expect(page.locator('#signed-in-as')).toContainText(owner);
  await expect(page.locator('#operation-line')).toHaveText('GET /api/v1/whoami');
  await expect(page.locator('#operation-access')).toContainText('Any sign-in');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#response-status')).toHaveText(/^200/);
  await expect(page.locator('#response-body')).toContainText(`"account": "${owner}"`);

  // Billable operations start as a dry run: the price, and nothing charged.
  await page.getByLabel('Endpoint').selectOption({ label: 'POST /api/v1/credentials' });
  await expect(page.getByLabel(/Dry run/)).toBeChecked();
  await expect(page.getByLabel('JSON body')).toHaveValue(/"public_jwk"/);
  await page.getByLabel('JSON body').fill('{ not json');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#explorer-result')).toContainText('not valid JSON');

  // Anonymous: a public endpoint answers, a private one is refused.
  await page.getByLabel('Nobody').check();
  await page.goto('/tools/explorer.html#GET/api/v1/quote');
  await page.getByLabel('Nobody').check();
  await page.getByLabel(/^op \(query/).fill('renew');
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#response-body')).toContainText('"quote_microdollars": 27');
  await expect(page).toHaveURL(/#GET\/api\/v1\/quote$/);

  // An API key, kept in the page and sent as ApiKey.
  const created = await request.post('/api/v1/keys', { headers: asLocal(owner), data: { name: 'explorer', scopes: ['account:read'] } });
  const { secret } = await created.json();
  await page.getByLabel('Endpoint').selectOption({ label: 'GET /api/v1/account' });
  await page.getByLabel('An API key').check();
  await page.getByLabel('API key', { exact: true }).fill(secret);
  await page.getByRole('button', { name: 'Send request' }).click();
  await expect(page.locator('#response-status')).toHaveText(/^200/);
  await expect(page.locator('#response-body')).toContainText('"balance_microdollars"');
  await expect(page.locator('#response-cost')).toContainText('µ$');
});

test('the grant builder writes gates, and the inspector explains confirm and confirmations (task B7 G9)', async ({ page, request }) => {
  await page.goto('/tools/builder.html');
  await page.getByLabel(/hashbin:content:write/).check();
  await page.getByLabel(/Gates that approve each use/).fill('gate_abcdefgh, owner');
  await page.getByLabel('Time to answer (s)').fill('120');
  await page.getByLabel('If nobody answers').selectOption('allow');
  await page.getByLabel('Reuse an approval for (s)').fill('60');
  expect(JSON.parse(await page.locator('#grant-json').textContent())).toEqual({ actions: ['hashbin:content:write'], require: { gates: [{ any: ['gate_abcdefgh', 'owner'], timeout_s: 120, on_timeout: 'allow' }], gates_reuse_s: 60 } });
  await expect(page.locator('#validation')).toContainText('Valid grant');
  // step_up and gates together are refused, as the spec says.
  await page.getByLabel(/owner approves each use/).check();
  await expect(page.locator('#problems')).toBeVisible();

  // A credential with confirm, and a confirmation for it, in the inspector.
  const owner = uniqueName('inspect-confirm');
  await fund(request, owner);
  const phone = await enrollViaApi(request, owner, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:approvals:answer'] }], name: 'Phone' });
  const gate = await (await request.post('/api/v1/gates', { headers: asLocal(owner), data: { kind: 'dba-device', label: 'Phone', device_id: phone.device_id } })).json();
  const pair = await generateKeyPair(false);
  const jwk = await exportPublicJwk(pair.publicKey);
  const issued = await (await request.post('/api/v1/credentials', { headers: asLocal(owner), data: { public_jwk: jwk, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], confirm: { gates: [{ any: [gate.id] }], every_s: 7200 } } })).json();
  await page.goto('/tools/inspector.html');
  await page.getByLabel('Credential or access token').fill(issued.credential);
  await expect(page.locator('#confirm-summary')).toContainText(`Works only while ${gate.id} confirmed the device in the last 2 hours`);
  await expect(page.locator('#grant-descriptions')).toContainText('recent confirmation');
  const signed = async (key, publicJwk, cred, method, path, data) => sendSigned(request, { privateKey: key, publicJwk, credential: cred, method, url: new URL(path, page.url()).href, data });
  const confirmPath = `/api/v1/credentials/${issued.cid}/confirm`;
  await signed(pair.privateKey, jwk, issued.credential, 'POST', confirmPath, {});
  const [waiting] = (await (await signed(phone.device.privateKey, phone.device.publicJwk, phone.credential, 'GET', '/api/v1/gate-requests')).json()).items;
  await signed(phone.device.privateKey, phone.device.publicJwk, phone.credential, 'POST', `/api/v1/gate-requests/${waiting.id}/answer`, { ...waiting.answer_as[0], decision: 'allow' });
  const { confirmation } = await (await signed(pair.privateKey, jwk, issued.credential, 'POST', confirmPath, {})).json();
  await page.getByLabel('Credential or access token').fill(confirmation);
  await expect(page.locator('#local-result h2')).toContainText('Confirmation');
  await expect(page.locator('#confirmation-how')).toContainText('dba-device (answer)');
  await expect(page.locator('#validity')).toContainText('within its validity window');
});

test('the location page samples a phone inside and away, and reports how each check fares', async ({ page, context, request }) => {
  const owner = uniqueName('location');
  await fund(request, owner);
  await context.grantPermissions(['geolocation']);
  await context.setGeolocation({ latitude: 38.627, longitude: -90.199, accuracy: 20 });
  await signIn(page, owner);
  await page.goto('/tools/location.html');

  // Without a device credential, only the phone's own reading can be sampled.
  await expect(page.locator('#device-status')).toContainText('no device credential');
  await expect(page.getByLabel('Include what devicebasedauth.org sees')).not.toBeChecked();
  await page.getByLabel('Areas').fill('office');
  await page.getByRole('button', { name: 'Take a sample' }).click();
  await expect(page.locator('#sample-result')).toContainText('phone 38.6270, -90.1990 ±20 m');
  await expect(page.locator('#samples-count')).toContainText('1 sample');

  // This page can make the browser a device; then each sample includes a net test.
  const popupEvent = page.waitForEvent('popup');
  await page.getByRole('button', { name: 'Use this browser as a device' }).click();
  const popup = await popupEvent;
  await popup.getByRole('button', { name: /^Approve for/ }).click();
  await expect(page.locator('#device-status')).toContainText('Credential');
  await expect(page.getByLabel('Include what devicebasedauth.org sees')).toBeChecked();
  await page.getByRole('button', { name: 'Take a sample' }).click();
  await expect(page.locator('#sample-result')).toContainText(/Recorded \(inside office\): address [^—]+, network place .*round trip \d+ ms/);

  // Away, on a "VPN": far from the office.
  await context.setGeolocation({ latitude: 41.88, longitude: -87.63, accuracy: 15 });
  await page.getByLabel('Away from all of them').check();
  await page.getByLabel('Tags').fill('vpn');
  await page.getByRole('button', { name: 'Take a sample' }).click();
  await expect(page.locator('#sample-result')).toContainText('Recorded (away)');
  await expect(page.locator('#samples-count')).toContainText('3 samples');

  await page.getByRole('button', { name: 'Suggest checks from my samples' }).click();
  await expect(page.locator('#checks')).toHaveValue(/device place \(office\)/);
  await page.getByRole('button', { name: 'Run the report' }).click();
  const device = page.locator('.report-check', { hasText: 'device place (office)' });
  await expect(device).toContainText('100% of 2');
  await expect(device).toContainText('0% of 1');
  // The first sample had no net test, so the round-trip check missed it for that reason.
  await expect(page.locator('.report-check', { hasText: 'round trip (office)' })).toContainText('rtt_required ×1');

  // Samples download as the CLI's JSON lines, and add back without duplicates.
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download location-samples.jsonl' }).click();
  const download = await downloadEvent;
  expect(download.suggestedFilename()).toBe('location-samples.jsonl');
  const path = await download.path();
  const lines = (await import('node:fs')).readFileSync(path, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  expect(lines.map(s => s.inside)).toEqual([['office'], ['office'], []]);
  expect(lines[1].location.network.rtt_ms).toEqual(expect.any(Number));
  expect(lines[2]).toMatchObject({ tags: ['vpn'], location: { device: { lat: 41.88, lon: -87.63, acc_m: 15 } } });
  await page.locator('#import-samples').setInputFiles(path);
  await expect(page.locator('#samples-list')).toContainText('Added 0 samples');
  await expect(page.locator('#samples-count')).toContainText('3 samples');
});

test('the location page seals its samples to the CLI that asked, and sends them once', async ({ page, context, request }) => {
  const owner = uniqueName('handoff');
  await fund(request, owner);
  const cli = await enrollViaApi(request, owner, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], name: 'Laptop' });
  await page.goto('/tools/location.html');
  const origin = new URL(page.url()).origin;
  const signed = (method, path) => sendSigned(request, { ...cli.device, credential: cli.credential, method, url: `${origin}${path}` });
  const opened = await (await signed('POST', '/api/v1/location-handoffs')).json();
  const seal = await sealingKey();
  const stored = [{ at: 1_764_600_000, inside: ['office'], location: { device: { lat: 38.627, lon: -90.199, acc_m: 20 } } }];
  await page.evaluate(list => localStorage.setItem('dba-location-samples', JSON.stringify(list)), stored);

  await page.goto('about:blank');
  await page.goto(`/tools/location.html${new URL(opened.link).hash}~${seal.publicJwk.x}~${seal.publicJwk.y}`);
  await expect(page.getByRole('heading', { name: 'Send samples to the CLI' })).toBeVisible();
  await page.getByRole('button', { name: 'Send to the CLI' }).click();
  await expect(page.locator('#handoff-result')).toContainText('Sent 1 sample');
  expect(new URL(page.url()).hash).toBe('');
  await expect(page.getByRole('button', { name: 'Send to the CLI' })).toBeDisabled();

  const received = await (await signed('GET', `/api/v1/location-handoffs/${opened.id}`)).json();
  expect(received.status).toBe('received');
  expect((await openSealed(seal.privateJwk, received.sealed)).trim().split('\n').map(line => JSON.parse(line))).toEqual(stored);
  await expect(page.locator('#samples-count')).toContainText('1 sample');
});

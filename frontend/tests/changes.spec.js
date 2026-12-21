// Account changes a device or key asks its owner to approve (src/api/change-requests.js): the
// Approvals page shows each in full, with help, and makes exactly it or refuses it.
import { test, expect } from '@playwright/test';
import { separateVisitors, signIn, fund, uniqueName, asLocal } from './helpers.js';
import { expectHelp } from './help-check.js';
import { hotp } from '../../src/services/totp.js';

separateVisitors();

const unbase32 = text => { const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'; let bits = 0; let value = 0; const out = []; for (const c of text) { value = (value << 5) | A.indexOf(c); bits += 5; if (bits >= 8) { bits -= 8; out.push((value >> bits) & 255); } } return new Uint8Array(out); };
const code = (secret, offset = 0) => hotp(unbase32(secret), Math.floor(Date.now() / 30000) + offset);
const ok = async response => { expect(response.ok(), await response.text()).toBeTruthy(); return response.json(); };

/** An owner with an unfinished gate, and a key that asks for its removal. */
async function setup(request) {
  const owner = uniqueName('changes'); await fund(request, owner);
  const headers = asLocal(owner);
  const key = await ok(await request.post('/api/v1/keys', { headers, data: { name: 'CI', scopes: ['gates:read', 'gates:write'] } }));
  const gate = await ok(await request.post('/api/v1/gates', { headers, data: { kind: 'totp', label: 'Old phone' } }));
  const ask = async () => ok(await request.post('/api/v1/change-requests', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { kind: 'gate_remove', params: { gate: gate.id } } }));
  const gates = async () => (await ok(await request.get('/api/v1/gates', { headers }))).items.map(g => g.id);
  return { owner, headers, gate, ask, gates };
}

test('the Approvals page shows a change in full, denies one and makes the next', async ({ page, request }) => {
  const { owner, gate, ask, gates } = await setup(request);
  await ask();
  await signIn(page, owner);
  await page.goto('/app.html#approvals');
  const list = page.locator('#change-list');
  await expect(list).toContainText('Remove the gate “Old phone” (totp)');
  await expect(list).toContainText('An API key');
  await expect(list.getByRole('button', { name: 'Approve change' })).toHaveAccessibleDescription(/exactly the change written in its row/);
  await expectHelp(page);
  await list.getByRole('button', { name: 'Deny change' }).click();
  await expect(page.locator('#flash')).toContainText('Change denied.');
  expect(await gates()).toContain(gate.id);
  await ask(); await page.reload();
  await list.getByRole('button', { name: 'Approve change' }).click();
  await expect(page.locator('#flash')).toContainText('Change made: Remove the gate “Old phone”');
  await expect(list.getByRole('button')).toHaveCount(0);
  expect(await gates()).not.toContain(gate.id);
});

test('the approval link says what would change, and a code makes it', async ({ page, request }) => {
  const { headers, gate, ask, gates } = await setup(request);
  const app = await ok(await request.post('/api/v1/gates', { headers, data: { kind: 'totp', label: 'Phone' } }));
  await ok(await request.post(`/api/v1/gates/${app.id}/activate`, { headers, data: { code: await code(app.setup.secret, -1) } }));
  const made = await ask();
  await page.goto(made.gate_request.approve_url);
  await expect(page.locator('#gate-summary')).toContainText('Remove the gate “Old phone” (totp)');
  await page.getByLabel('Code from Phone').fill(await code(app.setup.secret));
  await page.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(page.locator('#gate-root')).toContainText('Approved. Thank you.');
  expect(await gates()).not.toContain(gate.id);
});

test('approving a passkey registers it in this browser', async ({ page, request }) => {
  const owner = uniqueName('changes-key'); await fund(request, owner);
  const headers = asLocal(owner);
  const key = await ok(await request.post('/api/v1/keys', { headers, data: { name: 'Agent', scopes: ['gates:read', 'gates:write'] } }));
  const made = await ok(await request.post('/api/v1/change-requests', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { kind: 'gate_add', params: { kind: 'webauthn', label: 'Yubikey' } } }));
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'usb', hasUserVerification: true, isUserVerified: true } });
  await signIn(page, owner);
  await page.goto('/app.html#approvals');
  await page.locator('#change-list').getByRole('button', { name: 'Approve change' }).click();
  await expect(page.locator('#flash')).toContainText('Change made: Add a gate that can approve requests for you: “Yubikey”');
  const seen = await ok(await request.get(`/api/v1/change-requests/${made.id}`, { headers: { Authorization: `ApiKey ${key.secret}` } }));
  expect(seen).toMatchObject({ status: 'applied', result: { kind: 'webauthn', state: 'active' } });
});

test('a change to a named list shows every entry it would hold', async ({ page, request }) => {
  const owner = uniqueName('changes-list'); await fund(request, owner);
  const headers = asLocal(owner);
  const key = await ok(await request.post('/api/v1/keys', { headers, data: { name: 'Agent', scopes: ['networks:read', 'networks:write'] } }));
  const list = await ok(await request.post('/api/v1/area-lists', { headers, data: { name: 'Offices', areas: [{ lat: 38.6, lon: -90.2, radius_m: 500 }] } }));
  const areas = Array.from({ length: 12 }, (_, i) => ({ lat: 40 + i, lon: -80, radius_m: 100 + i }));
  await ok(await request.post('/api/v1/change-requests', { headers: { Authorization: `ApiKey ${key.secret}` }, data: { kind: 'list_replace', params: { list: list.id, areas } } }));
  await signIn(page, owner);
  await page.goto('/app.html#approvals');
  const changes = page.locator('#change-list');
  await expect(changes).toContainText('add 12 areas: within 111 m of 51,-80');
  await changes.getByText('The whole list after this change (12)').click();
  await expect(changes.getByRole('listitem').filter({ hasText: 'within 100 m' })).toBeVisible();
  await expect(changes.getByRole('link', { name: '40,-80' })).toHaveAttribute('href', 'https://www.openstreetmap.org/?mlat=40&mlon=-80');
  await expectHelp(page);
  await changes.getByRole('button', { name: 'Approve change' }).click();
  await expect(page.locator('#flash')).toContainText('Change made: Change the area list “Offices”');
  expect((await ok(await request.get(`/api/v1/area-lists/${list.id}`, { headers }))).areas).toHaveLength(12);
});

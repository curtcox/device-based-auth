// Asking the owner to approve one exact change (todo/owner_requests.md, ^owner-approved-changes).
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, enroll, newDevice, settle, setFunds, meter, settleTally } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { hotp, stepAt } from './services/totp.js';
import { generateKeyPair, exportPublicJwk } from '../packages/verify/src/index.js';

const PATH = '/api/v1/change-requests';
const SITE = 'staging.localhost';
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const unbase32 = text => Uint8Array.from([...text].map(c => B32.indexOf(c).toString(2).padStart(5, '0')).join('').match(/.{8}/g), bits => parseInt(bits, 2));
const realNow = Date.now; let t; let env;
beforeEach(async () => { t = Date.UTC(2026, 11, 20, 12); Date.now = () => t; env = await testEnv(); await setFunds(env, 'alice', 5_000_000); });
afterEach(() => { Date.now = realNow; });

const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
/** A device of alice's with these dba:* actions, and a way to call the API as it. */
async function deviceWith(actions, extra = {}, lifetime_seconds) {
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions, ...extra }], lifetime_seconds, name: 'CI job' })).approve.body.credential;
  const as = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path.split('?')[0], credential), body });
  return { as, credential };
}
const webhookGate = async (label = 'Address checks') => ({ kind: 'webhook', label, url: 'https://example.com/address-check', purpose: 'address', public_jwk: await exportPublicJwk((await generateKeyPair(true)).publicKey) });
const ask = (as, kind, params, extra = {}) => as('POST', PATH, { kind, params, ...extra });
const gates = async () => (await owner('GET', '/api/v1/gates')).body.items.filter(g => !g.builtin);

describe('asking', () => {
  it('changes nothing, charges its price, and shows the change in full', async () => {
    const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']);
    const params = await webhookGate();
    const made = await ask(as, 'gate_add', params);
    expect(made.status).toBe(200);
    expect(made.body).toMatchObject({ kind: 'gate_add', status: 'pending', params, requester: { kind: 'device', name: 'CI job' }, cost_microdollars: price('change_request'), approve_url: expect.stringContaining('/app.html#approvals') });
    expect(made.body.summary).toContain('https://example.com/address-check');
    expect(made.body.expires_at).toBe(t + 900_000);
    expect(await gates()).toEqual([]);
    expect((await owner('GET', PATH)).body.items).toHaveLength(1);
  });

  it('is refused without the scope the change needs, and by whom it is not for', async () => {
    const { as } = await deviceWith(['dba:gates:read']);
    expect(await ask(as, 'gate_add', await webhookGate())).toMatchObject({ status: 403, body: { code: 'insufficient_scope' } });
    const site = await deviceWith(['dba:audiences:write'], { resources: ['other.example.com'] });
    expect(await ask(site.as, 'account_events_on', { audience: SITE })).toMatchObject({ status: 403, body: { code: 'insufficient_scope' } });
    expect((await owner('POST', PATH, { kind: 'gate_remove', params: { gate: 'gate_x' } })).body.code).toBe('change_request_not_needed');
    const { as: writer } = await deviceWith(['dba:gates:write']);
    expect((await ask(writer, 'anything', {})).body.code).toBe('invalid_change');
    expect((await ask(writer, 'gate_add', { kind: 'totp', label: 'Phone' })).body.code).toBe('invalid_change');
    expect((await ask(writer, 'gate_remove', { gate: 'gate_nobody' })).status).toBe(404);
    expect((await ask(writer, 'gate_add', await webhookGate(), { wait_seconds: 5 })).body.code).toBe('invalid_change');
  });

  it('is limited per credential, so a stolen one cannot flood the owner', async () => {
    const { as } = await deviceWith(['dba:gates:write']);
    for (let i = 0; i < 5; i++) expect((await ask(as, 'gate_add', await webhookGate(`Gate ${i}`), { wait_seconds: 60 })).status).toBe(200);
    expect(await ask(as, 'gate_add', await webhookGate())).toMatchObject({ status: 429, body: { code: 'too_many_change_requests' } });
    t += 61_000;
    for (let i = 0; i < 5; i++) expect((await ask(as, 'gate_add', await webhookGate(`More ${i}`), { wait_seconds: 60 })).status).toBe(200);
    t += 61_000;
    expect((await ask(as, 'gate_add', await webhookGate())).status).toBe(429);
    t += 3_600_000;
    expect((await ask(as, 'gate_add', await webhookGate())).status).toBe(200);
    // Another credential is not held up by it.
    expect((await ask((await deviceWith(['dba:gates:write'])).as, 'gate_add', await webhookGate())).status).toBe(200);
  });

  it('is what a refused direct change points to', async () => {
    const { as } = await deviceWith(['dba:gates:write']);
    expect(await as('POST', '/api/v1/gates', await webhookGate())).toMatchObject({ status: 403, body: { code: 'reverification_required', change_request: { url: PATH, method: 'POST', kind: 'gate_add' } } });
    expect((await as('DELETE', '/api/v1/gates/gate_x')).body.change_request.kind).toBe('gate_remove');
    // A code or a key needs a person at a page, so there is nothing to ask for.
    expect((await as('POST', '/api/v1/gates', { kind: 'totp', label: 'Phone' })).body.change_request).toBeUndefined();
  });
});

describe('approving from the dashboard', () => {
  it('makes exactly the change shown, once, and names who asked', async () => {
    const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']);
    const { id, digest } = (await ask(as, 'gate_add', await webhookGate())).body;
    expect(await owner('POST', `${PATH}/${id}/approve`, { digest: 'something-else' })).toMatchObject({ status: 409, body: { code: 'change_mismatch' } });
    const done = await owner('POST', `${PATH}/${id}/approve`, { digest });
    expect(done).toMatchObject({ status: 200, body: { status: 'applied', decided_by: 'session', result: { kind: 'webhook', purpose: 'address' } } });
    expect(await gates()).toHaveLength(1);
    expect((await owner('POST', `${PATH}/${id}/approve`, { digest })).status).toBe(409);
    expect((await as('GET', `${PATH}/${id}`)).body.status).toBe('applied');
    expect(await gates()).toHaveLength(1);
    const audit = (await owner('GET', '/api/v1/audit')).body.items;
    for (const type of ['change.requested', 'change.approved', 'change.applied', 'gate.created']) expect(audit.map(a => a.type)).toContain(type);
    expect(audit.find(a => a.type === 'change.applied').requester).toMatch(/^crd_/);
  });

  it('cannot be done by the device that asked, by a key, or after a denial or the deadline', async () => {
    const { as } = await deviceWith(['dba:session', 'dba:gates:write']);
    const first = (await ask(as, 'gate_add', await webhookGate())).body;
    expect((await as('POST', `${PATH}/${first.id}/approve`, { digest: first.digest })).status).toBe(403);
    const key = (await owner('POST', '/api/v1/keys', { name: 'k', scopes: ['gates:write'] })).body;
    expect((await call(env, 'POST', `${PATH}/${first.id}/approve`, { auth: `ApiKey ${key.key ?? key.secret}`, body: { digest: first.digest } })).status).toBe(403);
    expect((await owner('POST', `${PATH}/${first.id}/deny`, { digest: first.digest })).body.status).toBe('denied');
    expect((await owner('POST', `${PATH}/${first.id}/approve`, { digest: first.digest })).body.code).toBe('request_settled');
    const late = (await ask(as, 'gate_add', await webhookGate(), { wait_seconds: 60 })).body;
    t += 61_000;
    expect(await owner('POST', `${PATH}/${late.id}/approve`, { digest: late.digest })).toMatchObject({ status: 410, body: { code: 'expired' } });
    expect((await as('GET', `${PATH}/${late.id}`)).body.status).toBe('expired');
    expect(await gates()).toEqual([]);
  });

  it('gives nothing to a credential revoked since it asked, and hides changes from others', async () => {
    const { as, credential } = await deviceWith(['dba:gates:write']);
    const { id, digest } = (await ask(as, 'gate_add', await webhookGate())).body;
    const other = await deviceWith(['dba:gates:write']);
    expect((await other.as('GET', `${PATH}/${id}`)).status).toBe(404);
    expect((await other.as('GET', PATH)).body.items).toEqual([]);
    const { cid } = JSON.parse(atob(credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    await owner('DELETE', `/api/v1/credentials/${cid}`);
    expect((await owner('POST', `${PATH}/${id}/approve`, { digest })).body).toMatchObject({ status: 'failed', error: { code: 'requester_revoked' } });
    expect(await gates()).toEqual([]);
  });
});

describe('approving with a gate', () => {
  /** An authenticator app on the account, and the code it shows now. */
  async function authenticator() {
    const { id, setup } = (await owner('POST', '/api/v1/gates', { kind: 'totp', label: 'Phone' })).body;
    const code = async () => hotp(unbase32(setup.secret), stepAt(t));
    await owner('POST', `/api/v1/gates/${id}/activate`, { code: await code() });
    t += 60_000;
    return { id, code };
  }

  it('the approval link and its factor make the change', async () => {
    const app = await authenticator();
    const { as } = await deviceWith(['dba:gates:write']);
    const made = (await ask(as, 'gate_add', await webhookGate())).body;
    expect(made.gate_request).toMatchObject({ purpose: 'change', action: 'gate_add', resource: made.summary, change: { id: made.id, digest: made.digest } });
    const token = made.gate_request.approve_url.split('#')[1];
    const answer = async body => call(env, 'POST', `/api/v1/gate-links/${encodeURIComponent(token)}/answer`, { body: { entry: 0, gate: app.id, ...body } });
    expect((await answer({ decision: 'allow', totp: { code: '000000' } })).status).toBe(403);
    expect((await as('GET', `${PATH}/${made.id}`)).body.status).toBe('pending');
    expect((await answer({ decision: 'allow', totp: { code: await app.code() } })).body).toMatchObject({ status: 'allowed', change: { status: 'applied' } });
    expect(await as('GET', `${PATH}/${made.id}`)).toMatchObject({ body: { status: 'applied', decided_by: app.id } });
    expect((await gates()).map(g => g.kind).sort()).toEqual(['totp', 'webhook']);
  });

  it('never asks the device that asks, and a gate\'s no is final', async () => {
    const asker = await deviceWith(['dba:gates:write', 'dba:approvals:answer']);
    const { sub } = JSON.parse(atob(asker.credential.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    await owner('POST', '/api/v1/gates', { kind: 'dba-device', label: 'Itself', device_id: sub });
    expect((await ask(asker.as, 'gate_add', await webhookGate())).body.gate_request).toBeUndefined();
    const app = await authenticator();
    const made = (await ask(asker.as, 'gate_add', await webhookGate())).body;
    expect(made.gate_request.entries[0].any).toEqual([app.id]);
    const token = made.gate_request.approve_url.split('#')[1];
    await call(env, 'POST', `/api/v1/gate-links/${encodeURIComponent(token)}/answer`, { body: { entry: 0, gate: app.id, decision: 'deny', totp: { code: await app.code() } } });
    expect((await asker.as('GET', `${PATH}/${made.id}`)).body.status).toBe('denied');
    expect((await owner('POST', `${PATH}/${made.id}/approve`, { digest: made.digest })).status).toBe(409);
  });
});

describe('the changes', () => {
  it('account_events_on turns them on for the webhook that was approved, and no other', async () => {
    const registered = await owner('POST', '/api/v1/audiences', { name: SITE, namespace: 'acme', catalog: [{ action: 'acme:read', description: 'Read' }] });
    expect(registered.body).toMatchObject({ owner: 'alice' });
    expect((await owner('PATCH', `/api/v1/audiences/${SITE}`, { revocation_webhook: `https://${SITE}/hook` })).body.error).toBeUndefined();
    const { as } = await deviceWith(['dba:audiences:read', 'dba:audiences:write'], { resources: [SITE] });
    expect((await as('PATCH', `/api/v1/audiences/${SITE}`, { account_events: true })).body.change_request.kind).toBe('account_events_on');
    const first = (await ask(as, 'account_events_on', { audience: SITE })).body;
    expect(first.params.webhook).toBe(`https://${SITE}/hook`);
    await as('PATCH', `/api/v1/audiences/${SITE}`, { revocation_webhook: `https://${SITE}/elsewhere` });
    expect((await owner('POST', `${PATH}/${first.id}/approve`, { digest: first.digest })).body).toMatchObject({ status: 'failed', error: { code: 'change_outdated' } });
    const second = (await ask(as, 'account_events_on', { audience: SITE })).body;
    expect((await owner('POST', `${PATH}/${second.id}/approve`, { digest: second.digest })).body).toMatchObject({ status: 'applied', result: { audience: SITE, account_events: true } });
    expect((await ask(as, 'account_events_on', { audience: SITE })).body.code).toBe('already_done');
  });

  it('gate_remove removes it, and an attempt that died part way is finished by the next', async () => {
    const gate = (await owner('POST', '/api/v1/gates', await webhookGate())).body;
    const { as } = await deviceWith(['dba:gates:write']);
    const removal = (await ask(as, 'gate_remove', { gate: gate.id })).body;
    expect((await owner('POST', `${PATH}/${removal.id}/approve`, { digest: removal.digest })).body.status).toBe('applied');
    expect(await gates()).toEqual([]);
    const adding = (await ask(as, 'gate_add', await webhookGate())).body;
    const account = env.ACCOUNTS.get('alice');
    await account.op_decide_change_request({ id: adding.id, digest: adding.digest, approve: true }, t);
    const claim = await account.op_claim_change_request({ id: adding.id }, t);
    await account.op_create_gate({ input: claim.change.params, account: 'alice', change_id: adding.id }, t);
    expect((await as('GET', `${PATH}/${adding.id}`)).body.status).toBe('applying');
    t += 61_000;
    expect((await as('GET', `${PATH}/${adding.id}`)).body.status).toBe('applied');
    expect(await gates()).toHaveLength(1);
  });
});

it('works over MCP: an agent asks, and reads what became of it', async () => {
  const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']);
  const tool = async (name, args) => {
    const { body } = await as('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return { isError: body.result.isError, data: JSON.parse(body.result.content[0].text) };
  };
  const made = await tool('request_change', { kind: 'gate_add', params: await webhookGate(), wait_seconds: 3600 });
  expect(made).toMatchObject({ isError: false, data: { status: 'pending', expires_at: t + 3_600_000 } });
  expect((await tool('get_change_request', { id: made.data.id })).data.status).toBe('pending');
  await owner('POST', `${PATH}/${made.data.id}/approve`, { digest: made.data.digest });
  expect((await tool('get_change_request', { id: made.data.id })).data).toMatchObject({ status: 'applied', result: { kind: 'webhook' } });
  expect((await tool('request_change', { kind: 'nope', params: {} })).data.code).toBe('invalid_change');
});

it('is forgotten 30 days after it expires', async () => {
  const { as } = await deviceWith(['dba:gates:write'], {}, 90 * 86400);
  const { id } = (await ask(as, 'gate_add', await webhookGate())).body;
  const account = env.ACCOUNTS.get('alice');
  const compactAt = async () => { await account.storage.put('compaction', { next_at: t }); await account.compact(t); };
  t += 29 * 86400000; await compactAt();
  expect((await owner('GET', `${PATH}/${id}`)).body.status).toBe('expired');
  t += 2 * 86400000; await compactAt();
  expect((await owner('GET', `${PATH}/${id}`)).status).toBe(404);
});

it('fits the counts its price is floored on, with a month starting', async () => {
  t = Date.UTC(2027, 0, 31, 12);
  const m = meter(env); const { as } = await deviceWith(['dba:gates:write'], {}, 5 * 86400);
  const whole = async () => {
    const made = (await ask(as, 'gate_add', await webhookGate())).body;
    const { body } = await owner('POST', `${PATH}/${made.id}/approve`, { digest: made.digest });
    expect(body.status).toBe('applied'); await settle(env);
  };
  await whole(); t += 86400000; await settleTally(env); m.reset(); await whole();
  const got = m.read();
  // Later: the ledger, receipt, four audits and the change itself are deleted by compaction.
  expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.change_request.doRequests);
  expect(got.rowWrites + 7).toBeLessThanOrEqual(OPERATIONS.change_request.rowWrites);
});

describe('gates over MCP and change requests (^gates-mcp)', () => {
  const toolOf = as => async (name, args) => {
    const { body } = await as('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(body.result.content[0].text);
  };
  const approve = ({ id, digest }) => owner('POST', `${PATH}/${id}/approve`, { digest });

  it('adds an address-check webhook from its public key, and refuses a private one', async () => {
    const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']); const tool = toolOf(as);
    const input = await webhookGate();
    const refused = await tool('add_gate', { ...input, public_jwk: { ...input.public_jwk, d: 'c2VjcmV0' } });
    expect(refused).toMatchObject({ code: 'invalid_gate', error: expect.stringContaining('private key') });
    expect(JSON.stringify(refused)).not.toContain('c2VjcmV0');
    const made = await tool('add_gate', { ...input, wait_seconds: 3600 });
    expect(made).toMatchObject({ status: 'pending', kind: 'gate_add', expires_at: t + 3_600_000 });
    await approve(made);
    expect(await tool('get_change_request', { id: made.id })).toMatchObject({ status: 'applied', result: { kind: 'webhook', purpose: 'address', state: 'active' } });
  });

  it('gives a passkey\'s registration to the approver alone, and shows its state to who asked', async () => {
    const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']); const tool = toolOf(as);
    const { id: app } = (await owner('POST', '/api/v1/gates', { kind: 'totp', label: 'Phone' })).body;
    const made = await tool('add_gate', { kind: 'webauthn', label: 'Yubikey' });
    // No gate can approve it from elsewhere: nobody would be there to register the key.
    expect(made.gate_request).toBeUndefined();
    expect(made.approve_url).toMatch(/\/app\.html#approvals&account=.+$/);
    const approved = (await approve(made)).body;
    expect(approved).toMatchObject({ status: 'applied', result: { kind: 'webauthn', state: 'pending' }, setup: { public_key: { challenge: expect.any(String) } } });
    const seen = await tool('get_change_request', { id: made.id });
    expect(seen.result.state).toBe('pending');
    expect(JSON.stringify(seen)).not.toContain(approved.setup.public_key.challenge);
    // Finishing it needs the owner's session, not the credential that asked.
    expect((await as('POST', `/api/v1/gates/${approved.result.id}/activate`, { registration: {} })).body.code).toBe('reverification_required');
    await owner('DELETE', `/api/v1/gates/${approved.result.id}`);
    expect((await tool('get_change_request', { id: made.id })).result.state).toBe('deleted');
    expect(app).toBeTruthy();
  });

  it('says what names a gate before removing it, and does not ask for what would be refused', async () => {
    const gate = (await owner('POST', '/api/v1/gates', await webhookGate('Approver'))).body.id;
    const { as } = await deviceWith(['dba:gates:write', 'dba:gates:read']); const tool = toolOf(as);
    expect((await tool('get_gate', { id: gate })).used_by).toEqual({ credentials: [], sign_in_gates: [] });
    await enroll(env, 'alice', await newDevice(), { aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'], require: { gates: [{ any: [gate] }] } }], name: 'Release bot' });
    expect((await tool('get_gate', { id: gate })).used_by.credentials).toEqual([expect.objectContaining({ device_name: 'Release bot', aud: ['hashbin.org'] })]);
    const made = await tool('remove_gate', { gate });
    expect(made.summary).toContain('1 credential for hashbin.org names it (Release bot)');
    await owner('POST', '/api/v1/settings/recovery-codes', {});
    expect((await owner('PUT', '/api/v1/settings/sign-in-gates', { default: [{ any: [gate], timeout_s: 60, on_timeout: 'deny' }] })).status).toBe(200);
    expect(await tool('remove_gate', { gate })).toMatchObject({ code: 'gate_in_sign_in_gates' });
    // Approved although sign-in gates came to name it since: refused, and the gate stays.
    await approve(made);
    expect(await tool('get_change_request', { id: made.id })).toMatchObject({ status: 'failed', error: { code: 'gate_in_sign_in_gates' } });
    expect((await gates()).map(g => g.id)).toContain(gate);
  });
});

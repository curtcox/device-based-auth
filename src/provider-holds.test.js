import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, setFunds, funds, runAlarms } from '../test-utils/env.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { price } from './utils/pricing.js';
import { HOLD_STALE_MS } from './durable-objects/account/operator-payer.js';

// PRINCIPLES.md §4.1.3: a paid action reserves its worst-case cost before it runs, and one whose
// reservation fails has no effect. Vendor calls wait on the network, so several run at once.
const PATH = '/api/v1/github/proxy/repositories/101/issues';
const FEE = price('provider_proxy');
let env; let device; let credential; let t; let writes; let vendor; const realNow = Date.now;

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  const gh = await createFakeGithub({ now: () => t });
  gh.addInstallation({ id: 1001, account: { id: 5001, login: 'acme', type: 'Organization' }, permissions: { metadata: 'read', contents: 'write', issues: 'write' }, repositories: [{ id: 101, full_name: 'acme/api', private: true, owner: { id: 5001 } }] });
  gh.addOAuthCode('code', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });
  writes = 0;
  vendor = async () => Response.json({ number: 1 }, { status: 201 });
  const issues = request => new URL(request.url ?? request).pathname.endsWith('/issues');
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ github_app: true }), GITHUB_APP_ID: gh.appId, GITHUB_APP_SLUG: 'dba-test-app', GITHUB_APP_PRIVATE_KEY: gh.appPrivateKeyPem,
    GITHUB_CLIENT_ID: gh.clientId, GITHUB_CLIENT_SECRET: gh.clientSecret, GITHUB_WEBHOOK_SECRET: gh.webhookSecret,
    PROVIDER_SEALING_KEYS: JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]),
    PROVIDER_FETCH: (url, init) => { if (!issues(url)) return gh.fetcher(url, init); writes++; return vendor(); }
  });
  await setFunds(env, 'alice', 1_000_000);
  expect((await call(env, 'POST', '/api/v1/github/installations', { auth: 'alice', body: { installation_id: 1001, code: 'code' } })).status).toBe(200);
  device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, { aud: ['github.com'], grants: [{ actions: ['github:issues:write'], resources: ['repo:101'] }] });
  credential = approve.body.credential;
});
afterEach(() => { Date.now = realNow; });

const open = async () => call(env, 'POST', PATH, { headers: await device.headers('POST', PATH, credential), body: { title: 'Hello' } });
const reserved = async () => Object.values((await env.ACCOUNTS.get('alice').storage.get('tally:a:alice')).reservations);

describe('money held for vendor calls', () => {
  it('lets only the calls the balance covers reach the vendor when several run at once', async () => {
    await setFunds(env, 'alice', FEE);
    let release; const answered = new Promise(resolve => { release = resolve; });
    vendor = async () => { await answered; return Response.json({ number: 1 }, { status: 201 }); };
    const asked = [open(), open(), open()];
    // Two are refused while the first still waits for the vendor.
    const refused = await Promise.all([Promise.race(asked), new Promise(resolve => { setTimeout(resolve, 50); })]);
    expect(refused[0].status).toBe(402);
    release();
    expect((await Promise.all(asked)).map(r => r.status).sort()).toEqual([201, 402, 402]);
    expect(writes).toBe(1);
    expect(await funds(env, 'alice')).toBe(0);
  });

  it('frees the hold when the vendor cannot be reached, or the call is refused first', async () => {
    const before = await funds(env, 'alice');
    vendor = async () => { throw new Error('unreachable'); };
    expect((await open()).status).toBe(502);
    const outside = '/api/v1/github/proxy/repositories/999/issues';
    expect((await call(env, 'POST', outside, { headers: await device.headers('POST', outside, credential), body: { title: 'x' } })).status).toBeGreaterThanOrEqual(400);
    expect(await reserved()).toEqual([]);
    expect(await funds(env, 'alice')).toBe(before);
  });

  it('charges a hold once, and only an abandoned one after it goes stale', async () => {
    const account = env.ACCOUNTS.get('alice');
    const before = await funds(env, 'alice');
    const { hold_id } = await account.op_provider_hold({ provider: 'github', kind: 'provider_proxy', amount: FEE }, t);
    t += HOLD_STALE_MS - 1; await runAlarms(env);
    expect(await reserved()).toEqual([FEE]);
    t += 1; await runAlarms(env);
    expect(await reserved()).toEqual([]);
    expect(await funds(env, 'alice')).toBe(before - FEE);
    // A settlement that arrives after all charges nothing more, and cannot free it either.
    expect((await account.op_provider_settle({ hold_id, amount: FEE }, t)).charged).toBe(0);
    expect((await account.op_provider_release({ hold_id }, t)).released).toBe(false);
    expect(await funds(env, 'alice')).toBe(before - FEE);
  });
});

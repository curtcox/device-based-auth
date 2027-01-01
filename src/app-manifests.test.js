import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { testEnv, call, newDevice, setFunds } from '../test-utils/env.js';
import { inspectCredential } from '../packages/verify/src/credential.js';
import { price, floorPrice } from './utils/pricing.js';
import { joinedSummary } from '../test-utils/joined.js';
import { gateHelpers } from '../test-utils/gates.js';
import { OPERATIONS } from './utils/cost-policy.js';

const origin = 'https://doorbell.example';
const manifest = () => ({ dba_app: 1, name: 'Doorbell log', origins: [origin], purpose: 'Publish rings and notify the owner.',
  grants: [{ aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 }, { aud: 'subetha.us', actions: ['subetha:publish'], resources: ['@me/doorbell_*'], budget_usd_per_month: 1 }], budget_usd_per_month: 1 });
let env, fetcher, spending;
const storage = () => env.ACCOUNTS.get('alice').storage;
const object = () => env.ACCOUNTS.get('alice');
const start = async (value = manifest(), extra = {}) => {
  const device = await newDevice();
  const request = await device.enrollRequest({ manifest: value, requested_by: origin, ...extra });
  return { device, ...(await call(env, 'POST', '/api/v1/enrollments', { body: { request } })) };
};
const approve = (request, body = {}, auth = 'alice') => call(env, 'POST', '/api/v1/enrollments/approve', { auth, body: { request, ...body } });
const check = cid => call(env, 'GET', `/api/v1/credentials/${cid}/budget`, { auth: 'alice' });
const issued = async body => { const began = await start(); expect(began.status).toBe(200); const result = await approve(began.body.request, body); expect(result.status, JSON.stringify(result.body)).toBe(200); return { ...result.body, device: began.device }; };

beforeEach(async () => {
  spending = {};
  fetcher = vi.fn(async url => {
    const u = new URL(url); const site = u.hostname;
    const ids = u.searchParams.get('credentials')?.split(',') || [];
    return Response.json({ ...joinedSummary(site), credential_spend_version: 1, credential_spend_month: new Date().toISOString().slice(0, 7), spent_month_by_credential: Object.fromEntries(ids.map(cid => [cid, spending[site] || 0])) });
  });
  env = await testEnv({ JOINED_FETCH: fetcher });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
  await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'subetha.us'] } });
});
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('composite app enrollment and soft budgets (B11 J5)', () => {
  it('prepays retention of actual worst-case app metadata, its signed copy and the monitor index', async () => {
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
    const value = manifest(); value.name = '界'.repeat(100); value.origins = [`https://${'a'.repeat(288)}.com`];
    value.grants.push({ aud: 'cronly.org', actions: ['cronly:run'], budget_usd_per_month: 1 });
    const began = await start(value, { requested_by: value.origins[0] });
    const result = await approve(began.body.request); expect(result.status).toBe(200);
    let removed = false;
    fetcher.mockImplementation(async () => {
      if (!removed) { removed = true; await call(env, 'DELETE', '/api/v1/joined', { auth: 'alice' }); }
      return Response.json({});
    });
    expect((await check(result.body.cid)).body.errors).toHaveLength(4);
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
    await setFunds(env, 'alice', 0);
    expect((await check(result.body.cid)).status).toBe(402);
    const record = await storage().get(`cred:${result.body.cid}`);
    // Use actual stored fields so new metadata enlarges this measurement. Upscale numbers
    // to the largest JSON integer representation and include the alternate month-stop field.
    const largestNumbers = value => JSON.parse(JSON.stringify(value, (_, item) => typeof item === 'number' ? Number.MAX_SAFE_INTEGER : item));
    const budget = largestNumbers({ ...record.app_budget, next_check_at: Number.MAX_SAFE_INTEGER, exceeded_month: '2026-11' });
    const signedApp = largestNumbers(inspectCredential(record.jws).payload.app);
    const bytes = value => new TextEncoder().encode(JSON.stringify(value)).length;
    const retained = bytes({ app: record.app, app_budget: budget }) + Math.ceil(bytes({ app: signedApp }) / 3) * 4 + bytes({ [record.cid]: Number.MAX_SAFE_INTEGER });
    expect(retained).toBeLessThanOrEqual(3 * 1024);
    expect(OPERATIONS.app_budget_check.storageKBMonths).toBeGreaterThanOrEqual(Math.ceil(retained / 1024) * 13);
  });
  it('describes one consent, issues one multi-site app credential, and prepays its first check', async () => {
    const began = await start(); expect(began.status).toBe(200);
    const described = await call(env, 'POST', '/api/v1/enrollments/describe', { body: { request: began.body.request } });
    expect(described.body).toMatchObject({ app: { name: 'Doorbell log', origin }, budget_check_interval_seconds: 86400, price_microdollars: price('issue') + price('app_budget_check') });
    const quote = await call(env, 'POST', '/api/v1/enrollments/approve?dry_run=1', { auth: 'alice', body: { request: began.body.request } });
    expect(quote.body).toMatchObject({ price_microdollars: price('issue') + price('app_budget_check'), cost_microdollars: 0 });
    const result = await approve(began.body.request); expect(result.status).toBe(200);
    expect(result.body.cost_microdollars).toBe(price('issue') + price('app_budget_check'));
    expect(inspectCredential(result.body.credential).payload).toMatchObject({ app: { name: 'Doorbell log', origin }, aud: ['hashbin.org', 'subetha.us'] });
    expect((await check(result.body.cid)).body).toMatchObject({ state: 'active', spent_microdollars: 0, cost_microdollars: 0 });
    expect((await check(result.body.cid)).body.cost_microdollars).toBe(price('app_budget_check'));
    expect(price('app_budget_check')).toBe(floorPrice('app_budget_check'));
    expect(fetcher.mock.calls.every(([url]) => new URL(url).searchParams.get('credentials') === result.body.cid)).toBe(true);
  });
  it('lets the owner lower budgets and refuses widening, conflicting requests, or metadata injection', async () => {
    let began = await start(manifest(), { aud: ['cronly.org'] }); expect(began.body.code).toBe('invalid_manifest');
    began = await start();
    expect((await approve(began.body.request, { budget_usd_per_month: 2 })).body.code).toBe('invalid_manifest');
    expect((await approve(began.body.request, { grants: [{ actions: ['hashbin:content:write'] }] })).body.code).toBe('invalid_manifest');
    const lower = manifest().grants.map(g => ({ actions: g.actions, ...(g.resources ? { resources: g.resources } : {}), limits: { spend_usd_per_month: 0.1 } }));
    const result = await approve(began.body.request, { grants: lower, budget_usd_per_month: 0.15, app: { origin: 'https://evil.example' } });
    expect(result.status).toBe(200);
    expect(inspectCredential(result.body.credential).payload.app.origin).toBe(origin);
    expect((await storage().get(`cred:${result.body.cid}`)).app_budget.limit_microdollars).toBe(150000);
  });
  it('requires sharing and recent owner approval, without issuing to a different account', async () => {
    const began = await start();
    await call(env, 'DELETE', '/api/v1/joined', { auth: 'alice' });
    expect((await approve(began.body.request)).body.code).toBe('app_sharing_required');
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1000 } });
    expect((await approve(began.body.request, {}, 'bob')).body.code).toBe('app_sharing_required');
    expect((await storage().list({ prefix: 'cred:' })).size).toBe(1);
  });
  it('requires deployed recurring-spend coverage before approving an app', async () => {
    const began = await start(); env.JOINED_STUBS = 'false'; delete env.JOINED_FETCH;
    env.JOINED_DISCOVERY_FETCH = async url => {
      const site = new URL(url).hostname;
      return Response.json({ name: site, summary_url: `https://${site}/${site === 'subetha.us' ? 'v1' : 'api'}/dba/summary`, service_tokens: ['joined-view'], credential_spend_version: 1 });
    };
    expect((await approve(began.body.request)).body.code).toBe('service_not_enabled');
    expect(fetcher).not.toHaveBeenCalled();
    expect((await storage().list({ prefix: 'cred:' })).size).toBe(1);
  });
  it('revokes on combined spend, including a known lower bound when another site is unavailable', async () => {
    const app = await issued(); spending['hashbin.org'] = 600000; spending['subetha.us'] = 500000;
    const result = await check(app.cid); expect(result.body.state).toBe('tripped');
    const stored = await storage().get(`cred:${app.cid}`); expect(stored.revoked_at).toBeTruthy();
    expect(stored.app_budget.spent_microdollars).toBe(1100000);
    expect((await check(app.cid)).body.state).toBe('revoked');
  });
  it('reports missing and stale spend as unavailable, and never treats a partial total as complete', async () => {
    const app = await issued(); fetcher.mockImplementation(async url => Response.json(joinedSummary(new URL(url).hostname)));
    const result = await check(app.cid); expect(result.body).toMatchObject({ state: 'unavailable', spent_microdollars: 0 });
    expect(result.body.errors).toHaveLength(2); expect((await storage().get(`cred:${app.cid}`)).revoked_at).toBeUndefined();
  });
  it('stops on a known over-budget lower bound even when another site is down', async () => {
    const app = await issued(); spending['hashbin.org'] = 1000001;
    const implementation = fetcher.getMockImplementation();
    fetcher.mockImplementation(url => new URL(url).hostname === 'subetha.us' ? Promise.reject(new Error('down')) : implementation(url));
    const result = await check(app.cid);
    expect(result.body.state).toBe('tripped'); expect(result.body.errors).toHaveLength(1);
    expect((await storage().get(`cred:${app.cid}`)).revoked_at).toBeTruthy();
  });
  it('blocks confirmation after an unconfirm budget trips, then permits it in the next UTC month', async () => {
    const { gate } = await gateHelpers(() => env).phoneGate();
    const app = await issued({ app_budget_action: 'unconfirm', confirm: { gates: [{ any: [gate], timeout_s: 120 }], every_s: 3600 } });
    spending['hashbin.org'] = 1000000;
    expect((await check(app.cid)).body.state).toBe('tripped');
    expect((await storage().get(`cred:${app.cid}`)).revoked_at).toBeUndefined();
    const path = `/api/v1/credentials/${app.cid}/confirm`;
    expect((await call(env, 'POST', path, { headers: await app.device.headers('POST', path, app.credential), body: {} })).body.code).toBe('app_budget_exceeded');
    const month = new Date(); const next = Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1);
    // Calling the account confirmation operation avoids making the unchanged credential appear
    // expired when a test happens to run at the start of a 31-day month.
    // The ledger's clock goes along: on the 1st of a 31-day month, next month is past the 30-day lease.
    const clock = vi.spyOn(Date, 'now').mockReturnValue(next);
    try { expect((await object().op_confirm_credential({ account: 'alice', cid: app.cid }, next)).status).toBe('pending'); } finally { clock.mockRestore(); }
  });
  it('revokes an exact app across credentials while leaving other apps and accounts alone', async () => {
    const one = await issued(); const two = await issued();
    const another = manifest(); another.name = 'Other app';
    const began = await start(another); const other = await approve(began.body.request);
    const result = await call(env, 'POST', '/api/v1/revoke-app', { auth: 'alice', body: { name: 'Doorbell log', origin } });
    expect(result.body.revoked.sort()).toEqual([one.cid, two.cid].sort());
    expect((await storage().get(`cred:${other.body.cid}`)).revoked_at).toBeUndefined();
    expect((await call(env, 'GET', `/api/v1/credentials/${one.cid}/budget`, { auth: 'bob' })).status).toBe(404);
  });
  it('pauses without fetching when funds run out, then resumes only on an owner check', async () => {
    const app = await issued(); await check(app.cid); fetcher.mockClear();
    await setFunds(env, 'alice', 0);
    const result = await check(app.cid); expect(result.status).toBe(402); expect(fetcher).not.toHaveBeenCalled();
    expect((await storage().get(`cred:${app.cid}`)).app_budget).toMatchObject({ state: 'paused', next_check_at: null });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000 } });
    expect((await check(app.cid)).body.state).toBe('active');
  });
  it('stops at revoked consent, and does not resurrect a credential revoked during a fetch', async () => {
    const app = await issued();
    await call(env, 'DELETE', '/api/v1/joined', { auth: 'alice' }); fetcher.mockClear();
    expect((await check(app.cid)).status).toBe(409); expect(fetcher).not.toHaveBeenCalled();
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'subetha.us'] } });
    const implementation = fetcher.getMockImplementation(); let revoked = false;
    fetcher.mockImplementation(async url => { if (!revoked) { revoked = true; await call(env, 'DELETE', `/api/v1/credentials/${app.cid}`, { auth: 'alice' }); } return implementation(url); });
    expect((await check(app.cid)).body.state).toBe('revoked');
    expect((await storage().get(`cred:${app.cid}`)).revoked_at).toBeTruthy();
  });
  it('checks at most one due app per alarm and schedules the next, surviving a cold restart', async () => {
    const one = await issued(); const two = await issued(); fetcher.mockClear();
    await env.ACCOUNTS.restart('alice');
    const at = Date.now() + 2000;
    await object().checkAppBudgets(at); expect(fetcher).toHaveBeenCalledTimes(2);
    await object().checkAppBudgets(at); expect(fetcher).toHaveBeenCalledTimes(4);
    await object().checkAppBudgets(at); expect(fetcher).toHaveBeenCalledTimes(4);
    for (const cid of [one.cid, two.cid]) expect((await storage().get(`cred:${cid}`)).app_budget.state).toBe('active');
  });
  it('fetches remote manifests only at the exact requesting-origin well-known URL with no redirects', async () => {
    env.APP_MANIFEST_FETCH = vi.fn(async () => Response.json(manifest()));
    expect((await start(`${origin}/.well-known/dba-app.json`)).status).toBe(200);
    expect(env.APP_MANIFEST_FETCH).toHaveBeenCalledWith(`${origin}/.well-known/dba-app.json`, expect.objectContaining({ redirect: 'manual' }));
    expect((await start('https://other.example/.well-known/dba-app.json')).body.code).toBe('invalid_manifest');
    env.APP_MANIFEST_FETCH.mockImplementation(async () => Response.redirect('https://other.example/manifest', 302));
    expect((await start(`${origin}/.well-known/dba-app.json`)).body.code).toBe('manifest_unavailable');
    env.APP_MANIFEST_FETCH.mockImplementation(async () => new Response('x'.repeat(8193)));
    expect((await start(`${origin}/.well-known/dba-app.json`)).body.code).toBe('body_too_large');
  });
});

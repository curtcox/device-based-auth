import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, settleTally } from '../test-utils/env.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { EXPORT_FORMAT } from './api/export.js';

// ^account-export (PRINCIPLES.md §3.1.1, spec/account-export.md): one paged, charged export of
// everything the account keeps, through the views the API already shows the owner.

let env;
beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('account export', () => {
  it('pages through every section, charging each page', async () => {
    for (let i = 0; i < 3; i++) await enroll(env, 'alice', await newDevice());
    await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'deploy', scopes: ['account:read'] } });
    await call(env, 'POST', '/api/v1/address-lists', { auth: 'alice', body: { name: 'Office', cidrs: ['203.0.113.0/24'] } });
    const before = await balance();
    const first = await call(env, 'GET', '/api/v1/export', { auth: 'alice' });
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ format: EXPORT_FORMAT, first_page: true, cost_microdollars: price('export'), next_cursor: null });
    for (const section of ['settings', 'gates', 'api_keys', 'enrollment_tokens', 'links', 'identities', 'trust_policies', 'address_lists', 'assertion_issuers', 'memberships', 'oauth_clients', 'agent_keys', 'push_subscriptions', 'audiences', 'credentials', 'devices', 'audit', 'ledger']) expect(first.body, section).toHaveProperty(section);
    expect(first.body.credentials).toHaveLength(3);
    expect(first.body.credentials.every(c => !('jws' in c))).toBe(true);
    expect(first.body.api_keys.map(k => k.name)).toEqual(['deploy']);
    expect(JSON.stringify(first.body)).not.toMatch(/dbak_/);
    expect(first.body.address_lists[0]).toMatchObject({ name: 'Office', count: 1 });
    expect(before - await balance()).toBe(price('export'));
  });

  it('continues paged sections with next_cursor until it is null', async () => {
    // More audit rows than one page: making and revoking a key writes two.
    for (let i = 0; i < 110; i++) {
      const made = await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: `k${i}`, scopes: ['account:read'] } });
      expect((await call(env, 'DELETE', `/api/v1/keys/${made.body.id}`, { auth: 'alice' })).status).toBe(200);
    }
    const pages = []; let cursor = null;
    do {
      const page = await call(env, 'GET', `/api/v1/export${cursor ? `?cursor=${cursor}` : ''}`, { auth: 'alice' });
      expect(page.status, JSON.stringify(page.body)).toBe(200);
      pages.push(page.body); cursor = page.body.next_cursor;
    } while (cursor && pages.length < 10);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages[1].first_page).toBe(false);
    expect(pages[1]).not.toHaveProperty('gates');
    const audit = pages.flatMap(p => p.audit ?? []);
    expect(new Set(audit.map(a => JSON.stringify(a))).size).toBe(audit.length);
    expect(audit.length).toBeGreaterThan(200);
  });

  it('quotes with ?dry_run=1, refuses bad cursors, other callers and empty balances', async () => {
    expect((await call(env, 'GET', '/api/v1/export?dry_run=1', { auth: 'alice' })).body).toMatchObject({ dry_run: true, op: 'export', price_microdollars: price('export') });
    expect((await call(env, 'GET', '/api/v1/export?cursor=nonsense', { auth: 'alice' })).body.code).toBe('invalid_cursor');
    expect((await call(env, 'GET', '/api/v1/export')).status).toBe(401);
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'k', scopes: ['account:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/export', { auth: `ApiKey ${key}` })).status).toBe(403);
    expect((await call(env, 'GET', '/api/v1/export', { auth: 'carol' })).status).toBe(402);
  });

  it('fits the export cost counts, across a day rollover', async () => {
    const realNow = Date.now; let t = Date.UTC(2026, 0, 31, 12); Date.now = () => t;
    let got;
    try {
      const m = meter(env);
      await call(env, 'GET', '/api/v1/export', { auth: 'alice' });
      t += 86400000; await settleTally(env); m.reset();
      expect((await call(env, 'GET', '/api/v1/export', { auth: 'alice' })).status).toBe(200);
      got = m.read();
    } finally { Date.now = realNow; }
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.export.doRequests);
    expect(got.rowWrites).toBeLessThanOrEqual(OPERATIONS.export.rowWrites);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, meter, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { OPERATIONS } from './utils/cost-policy.js';

// The D37 family operations (STATUS B17, todo/vendor_integrations.md §6) measured against their
// worst cases in src/utils/cost-policy.js, as src/cost-counts.test.js does for the others.

const DAY = 86400000;
let env; let m; let sts; let actions; const realNow = Date.now; let t;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 31, 12); Date.now = () => t;
  clearIssuerKeys();
  env = await testEnv(); m = meter(env);
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  actions = await fakeOidcIssuer({ issuer: 'https://token.actions.githubusercontent.com' });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher, actions.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const within = (op, got, later = { doRequests: 0, rowWrites: 0 }) => {
  expect(got.doRequests + later.doRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
  expect(got.rowWrites + later.rowWrites, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
};
// Compaction later deletes a charge's ledger and receipt rows and the audit row.
const compaction = { doRequests: 0, rowWrites: 3 };
const google = { provider: 'google', name: 'Vertex', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider' } };
const policy = { kind: 'github', name: 'release', match: { repository_id: 1, repository_owner_id: 2, ref: ['refs/heads/main'] }, aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }] };

describe('vendor operation costs', () => {
  it('trust_change: creating a link or a trust policy (month rollover included)', async () => {
    m.reset();
    const link = await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: google });
    expect(link.status).toBe(200);
    within('trust_change', m.read(), compaction);
    // The audience registry seeds itself once per deployment, not per policy.
    await call(env, 'GET', '/api/v1/audiences');
    t += DAY; m.reset();
    expect((await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: policy })).status).toBe(200);
    // The registry index row is deleted when the policy is (counted in trust_change).
    within('trust_change', m.read(), { doRequests: 0, rowWrites: 3 + 1 });
    // A policy that allows the bearer form also takes a status index and writes its service record.
    t += DAY; m.reset();
    expect((await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { ...policy, bearer_allowed: true } })).status).toBe(200);
    within('trust_change', m.read(), { doRequests: 0, rowWrites: 3 + 1 });
  });

  it('link_token: a cache miss on a new day flushes yesterday\'s aggregate', async () => {
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: google })).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' });
    await call(env, 'POST', `/api/v1/links/${link.id}/token`, { auth: 'alice', body: { operation: 'vertex' } });
    t += DAY; m.reset();
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/token`, { auth: 'alice', body: { operation: 'vertex' } })).status).toBe(200);
    within('link_token', m.read());
  });

  it('workload_exchange: an issue plus the policy lookup and the single-use row', async () => {
    const created = (await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: policy })).body;
    const exchange = async () => call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', policy: created.id, public_jwk: (await newDevice()).publicJwk, subject_token: await actions.token({ aud: ORIGIN, repository_id: '1', repository_owner_id: '2', ref: 'refs/heads/main', event_name: 'push' }) } });
    await exchange();
    t += DAY; m.reset();
    expect((await exchange()).status).toBe(200);
    // As issue: revocation, webhooks and compaction later (11 DO requests, 16 rows); plus the
    // single-use row's prune (1 row).
    within('workload_exchange', m.read(), { doRequests: 11, rowWrites: 16 + 1 });
  });

  it('workload_exchange, bearer form: no credential record, the policy record extended at most monthly', async () => {
    const created = (await call(env, 'POST', '/api/v1/workload/trust-policies', { auth: 'alice', body: { ...policy, bearer_allowed: true } })).body;
    const exchange = async () => call(env, 'POST', '/api/v1/workload/token', { body: { grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange', subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', policy: created.id, requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', subject_token: await actions.token({ aud: ORIGIN, repository_id: '1', repository_owner_id: '2', ref: 'refs/heads/main', event_name: 'push' }) } });
    await exchange();
    t += 340 * DAY; m.reset();
    expect((await exchange()).status).toBe(200);
    // Compaction later deletes the charge's ledger and receipt rows; the single-use row is pruned.
    within('workload_exchange', m.read(), { doRequests: 0, rowWrites: 2 + 1 });
  });
});

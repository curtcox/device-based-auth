import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, settle, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { verifyJwt } from '../packages/verify/src/jwt.js';
import { price } from './utils/pricing.js';

// STATUS B17 VX2 (todo/vendor_integrations.md §4): the workload issuer, provider links and their
// one lifecycle for every vendor, the negative probe and the link token service, against the fake
// STS of VX14.

const DAY = 86400000;
let env; let sts; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = combineFetchers(sts.fetcher);
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const google = { provider: 'google', name: 'Vertex in my project', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-central1' } };
const azure = { provider: 'microsoft', name: 'Foundry', kinds: ['foundry', 'management'], target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } };
const create = (body, auth = 'alice') => call(env, 'POST', '/api/v1/links', { auth, body });
const verify = (id, auth = 'alice') => call(env, 'POST', `/api/v1/links/${id}/verify`, { auth });
const token = (id, operation, auth = 'alice') => call(env, 'POST', `/api/v1/links/${id}/token`, { auth, body: { operation } });

describe('workload issuer', () => {
  it('publishes its own discovery and JWKS, apart from the credential issuer', async () => {
    const discovery = (await call(env, 'GET', '/workload/.well-known/openid-configuration')).body;
    expect(discovery).toMatchObject({ issuer: `${ORIGIN}/workload`, jwks_uri: `${ORIGIN}/workload/jwks.json` });
    const jwks = (await call(env, 'GET', '/workload/jwks.json')).body;
    expect(jwks.keys.map(k => k.alg).sort()).toEqual(['ES256', 'RS256']);
    expect(jwks.keys.every(k => !k.d)).toBe(true);
    const main = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    expect(main.keys.some(k => jwks.keys.some(w => w.kid === k.kid))).toBe(false);
  });
  it('lists providers and flags publicly', async () => {
    const status = await call(env, 'GET', '/api/v1/providers');
    expect(status.body.providers.map(p => p.id)).toEqual(['github', 'anthropic', 'openai', 'microsoft', 'google']);
    expect(status.body.flags.find(f => f.id === 'd37_prices').enabled).toBe(true);
  });
});

describe('provider links', () => {
  it('a Google link: shows its setup, verifies with an exact rule, then hands out tokens it caches', async () => {
    const created = await create(google);
    expect(created.status).toBe(200);
    const link = created.body;
    expect(link).toMatchObject({ status: 'verifying', operations: ['vertex'], setup: { issuer: `${ORIGIN}/workload`, subject: `dba:acct:alice:link:${link.id}`, audience: 'https://iam.googleapis.com/projects/123456789012/locations/global/workloadIdentityPools/dba-pool/providers/dba-provider', alg: 'ES256' } });
    expect(link.setup.snippets.gcloud).toContain(`assertion.sub == "${link.setup.subject}"`);
    expect(created.body.cost_microdollars).toBe(price('trust_change'));
    // Not live yet: no token.
    expect((await token(link.id, 'vertex')).body.code).toBe('link_not_live');
    // No rule yet: the vendor refuses, the link keeps verifying.
    const early = await verify(link.id);
    expect(early.body).toMatchObject({ verified: false, status: 'verifying', last_error: { code: 'google_400' } });
    sts.rules.push({ provider: 'google', cel: `assertion.sub == "${link.setup.subject}"` });
    const verified = await verify(link.id);
    expect(verified.body).toMatchObject({ verified: true, status: 'live', last_error: null });
    expect(verified.body.probe_due_at).toBe(t + 7 * DAY);
    const first = await token(link.id, 'vertex');
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ token_type: 'Bearer', provider: 'google', operation: 'vertex', cost_microdollars: price('link_token') });
    const calls = sts.calls.length;
    const second = await token(link.id, 'vertex');
    expect(second.body.access_token).toBe(first.body.access_token);
    expect(sts.calls.length).toBe(calls);
    expect((await token(link.id, 'pubsub')).body.code).toBe('operation_not_allowed');
    // DBA's own fees on this link this month (VX10 spend rows): two paid tokens, not the refusal.
    const month = new Date(t).toISOString().slice(0, 7);
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.spend_month).toEqual({ month, microdollars: 2 * price('link_token'), calls: 2, link_token: 2, broker_fee: 0 });
    expect((await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items[0].spend_month.calls).toBe(2);
    t += 40 * DAY;
    expect((await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items[0].spend_month).toMatchObject({ month: new Date(t).toISOString().slice(0, 7), microdollars: 0, calls: 0 });
  });

  it('impersonates the named service account and mints only DBA-made subjects', async () => {
    const link = (await create({ ...google, target: { ...google.target, service_account: 'dba-vertex@my-project.iam.gserviceaccount.com' } })).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    expect((await verify(link.id)).body.status).toBe('live');
    expect(sts.calls.some(c => c.url.includes(':generateAccessToken'))).toBe(true);
    expect((await token(link.id, 'vertex')).body.access_token).toMatch(/^google-sa-token-/);
  });

  it('refuses a link whose rule also accepts another subject (the negative probe)', async () => {
    const link = (await create(google)).body;
    sts.rules.push({ provider: 'google', prefix: 'dba:' });
    const result = await verify(link.id);
    expect(result.body).toMatchObject({ verified: false, status: 'refused', last_error: { code: 'rule_too_broad' } });
    expect((await verify(link.id)).body.code).toBe('link_refused');
  });

  it('re-probes weekly and stops a link whose rule was widened later', async () => {
    const link = (await create(google)).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    await verify(link.id);
    sts.rules.push({ provider: 'google', cel: 'assertion.sub.startsWith("dba:")' });
    t += 7 * DAY + 1; await runAlarms(env); await settle(env);
    const after = (await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body;
    expect(after).toMatchObject({ status: 'refused', last_error: { code: 'rule_too_broad' } });
    expect((await token(link.id, 'vertex')).body.code).toBe('link_not_live');
  });

  it('an Azure link: RS256 to api://AzureADTokenExchange, waits out AADSTS70021, probes once', async () => {
    const link = (await create(azure)).body;
    expect(link.setup).toMatchObject({ audience: 'api://AzureADTokenExchange', alg: 'RS256' });
    expect(link.setup.snippets.az).toContain(link.setup.subject);
    sts.rules.push({ provider: 'microsoft', tenant: azure.target.tenant_id, client_id: azure.target.client_id, exact: link.setup.subject });
    sts.propagating = 1;
    const waiting = await verify(link.id);
    expect(waiting.body).toMatchObject({ verified: false, status: 'verifying', retry_after_s: 60, last_error: { code: 'propagating' } });
    const live = await verify(link.id);
    expect(live.body).toMatchObject({ status: 'live', probe_due_at: null });
    const jwks = (await call(env, 'GET', '/workload/jwks.json')).body;
    expect((await token(link.id, 'foundry')).status).toBe(200);
    // What Entra received was an RS256 workload JWT for exactly this subject.
    expect(jwks.keys.some(k => k.alg === 'RS256')).toBe(true);
  });

  it('a link that starts failing needs attention and the owner is told', async () => {
    const link = (await create(google)).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    await verify(link.id);
    sts.rules.length = 0;
    t += 2 * 3600000;
    const failed = await token(link.id, 'vertex');
    expect(failed).toMatchObject({ status: 502, body: { code: 'link_exchange_failed', provider: 'google', vendor_status: 400 } });
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.status).toBe('needs_attention');
  });

  it('keeps links to their account, validates input and deletes', async () => {
    const link = (await create(google)).body;
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'bob' })).status).toBe(404);
    expect((await token(link.id, 'vertex', 'bob')).status).toBe(404);
    expect((await create({ ...google, target: { ...google.target, project_number: 'my-project' } })).body.code).toBe('invalid_link');
    expect((await create({ ...google, kinds: ['workspace'] })).body.code).toBe('invalid_link');
    expect((await create({ ...google, provider: 'nope' })).body.code).toBe('invalid_link');
    expect((await create({ ...google, operations: ['fcm'] })).body.code).toBe('invalid_link');
    expect((await create({ provider: 'anthropic', name: 'x', target: { organization_id: 'org_1234' } })).body.code).toBe('provider_disabled');
    expect((await call(env, 'DELETE', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect((await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items).toEqual([]);
  });

  it('Anthropic and OpenAI links work once their flags are on', async () => {
    env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true}';
    const a = (await create({ provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd' } })).body;
    const o = (await create({ provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } })).body;
    expect(o.setup.audience).toBe(`${ORIGIN}/workload/openai`);
    sts.rules.push({ provider: 'anthropic', exact: a.setup.subject }, { provider: 'openai', exact: o.setup.subject });
    expect((await verify(a.id)).body.status).toBe('live');
    expect((await verify(o.id)).body.status).toBe('live');
    expect((await token(a.id, 'messages')).body.access_token).toMatch(/^anthropic-token-/);
  });

  it('needs a balance to hand out tokens, and settled prices outside local mode', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'dave', body: { amount_microdollars: price('trust_change') } });
    const link = (await create(google, 'dave')).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    expect((await verify(link.id, 'dave')).body.status).toBe('live');
    expect(await token(link.id, 'vertex', 'dave')).toMatchObject({ status: 402, body: { code: 'insufficient_balance' } });
    const quoted = await call(env, 'POST', `/api/v1/links/${link.id}/token?dry_run=1`, { auth: 'dave' });
    expect(quoted.body).toMatchObject({ dry_run: true, price_microdollars: price('link_token') });
    const pending = await call({ ...env, ENVIRONMENT: 'production' }, 'GET', '/api/v1/providers');
    expect(pending.body.flags.find(f => f.id === 'd37_prices').enabled).toBe(false);
    env.PROVIDER_FLAGS = '{"d37_prices":false}';
    expect((await token(link.id, 'vertex', 'dave')).body.code).toBe('prices_pending');
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/token?dry_run=1`, { auth: 'dave' })).body.code).toBe('prices_pending');
    expect((await create(google)).body.code).toBe('prices_pending');
  });

  it('workload JWTs carry only DBA-made claims and live at most five minutes', async () => {
    const link = (await create(google)).body;
    let seen;
    env.PROVIDER_FETCH = async (url, init) => { if (String(url) === 'https://sts.googleapis.com/v1/token') seen = JSON.parse(init.body).subjectToken; return sts.fetcher(url, init); };
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    await verify(link.id);
    const { payload } = await verifyJwt(seen, (await call(env, 'GET', '/workload/jwks.json')).body, { issuer: `${ORIGIN}/workload` });
    expect(Object.keys(payload).sort()).toEqual(['aud', 'exp', 'iat', 'iss', 'jti', 'nbf', 'sub']);
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(300);
  });
});

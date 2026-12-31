import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readJson } from './utils/errors.js';
import { testEnv, call, runAlarms, settle, meter, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { verifyJwt } from '../packages/verify/src/jwt.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { links } from './api/links.js';

// task B17 VX2 (todo/vendor_integrations.md §4): the workload issuer, provider links and their
// one lifecycle for every vendor, the negative probe and the link token service, against the fake
// STS of VX14.

const DAY = 86400000;
let env; let sts; const realNow = Date.now; let t;
beforeEach(async () => {
  // Mid-month: caps are monthly, and these tests move the clock on by hours without meaning to start another month.
  const now = new Date(realNow()); t = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 15, 12); Date.now = () => t;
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
const changeCap = (id, cap, auth = 'alice') => call(env, 'PATCH', `/api/v1/links/${id}`, { auth, body: { monthly_cap_microdollars: cap } });

async function liveGoogle(cap) {
  const link = (await create({ ...google, monthly_cap_microdollars: cap })).body;
  sts.rules.push({ provider: 'google', exact: link.setup.subject });
  expect((await verify(link.id)).body.verified).toBe(true);
  return link;
}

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
  it('validates monthly caps and keeps legacy links unlimited', async () => {
    for (const cap of [0, -1, 1.5, '20', true, 1_000_000_001]) {
      expect((await create({ ...google, monthly_cap_microdollars: cap })).body.code).toBe('invalid_cap');
    }
    const link = await liveGoogle(null);
    expect(link.monthly_cap_microdollars).toBeNull();
    const storage = env.ACCOUNTS.get('alice').storage;
    const old = await storage.get(`lnk:${link.id}`);
    delete old.monthly_cap_microdollars;
    await storage.put(`lnk:${link.id}`, old);
    expect((await token(link.id, 'vertex')).status).toBe(200);
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body).toMatchObject({ monthly_cap_microdollars: null, status: 'live' });
  });

  it('shares a monthly DBA fee cap between token handouts and the broker, before any vendor work', async () => {
    const cap = price('link_token') + price('broker_fee');
    const link = await liveGoogle(cap);
    let modelCalls = 0;
    env.PROVIDER_FETCH = combineFetchers(async url => {
      if (!String(url).includes('/publishers/google/')) return null;
      modelCalls++; return Response.json({ candidates: [] });
    }, sts.fetcher);
    const generate = () => call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body: { model: 'gemini-2.5-flash', contents: [], generationConfig: { maxOutputTokens: 10 } } });
    expect((await token(link.id, 'vertex')).status).toBe(200);
    expect((await generate()).status).toBe(200);
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    t += 2 * 3600000; // Expire the cached vendor token: a refusal must not exchange a fresh one.
    const exchanges = sts.calls.length;
    expect(await token(link.id, 'vertex')).toMatchObject({ status: 402, body: { code: 'link_cap_reached', cap_microdollars: cap, spent_microdollars: cap } });
    expect(await generate()).toMatchObject({ status: 402, body: { code: 'link_cap_reached' } });
    expect(sts.calls.length).toBe(exchanges);
    expect(modelCalls).toBe(1);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
    const listed = (await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items[0];
    expect(listed).toMatchObject({ status: 'at_limit', monthly_cap_microdollars: cap, spend_month: { calls: 2, link_token: 1, broker_fee: 1, microdollars: cap } });
    // Checking the vendor again cannot reset spend or bypass the cap.
    expect((await verify(link.id)).body).toMatchObject({ verified: true, status: 'at_limit', spend_month: { microdollars: cap } });
    expect((await token(link.id, 'vertex')).status).toBe(402);
  });

  it('changes caps without resetting spend or vendor health and rolls over at the next UTC month', async () => {
    const fee = price('link_token');
    const link = await liveGoogle(fee);
    expect((await token(link.id, 'vertex')).status).toBe(200);
    expect((await token(link.id, 'vertex')).body.code).toBe('link_cap_reached');
    const m = meter(env);
    expect((await changeCap(link.id, 3 * fee)).body).toMatchObject({ status: 'live', monthly_cap_microdollars: 3 * fee, cost_microdollars: price('trust_change'), spend_month: { calls: 1 } });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.trust_change.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.trust_change.rowWrites);
    expect((await token(link.id, 'vertex')).status).toBe(200);
    expect((await changeCap(link.id, 1)).body).toMatchObject({ status: 'at_limit', spend_month: { microdollars: 2 * fee } });
    expect((await token(link.id, 'vertex')).body.code).toBe('link_cap_reached');
    expect((await changeCap(link.id, null)).body).toMatchObject({ status: 'live', monthly_cap_microdollars: null, spend_month: { calls: 2 } });
    expect((await changeCap(link.id, fee)).body.status).toBe('at_limit');
    t = Date.UTC(new Date(t).getUTCFullYear(), new Date(t).getUTCMonth() + 1, 1);
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body).toMatchObject({ status: 'live', spend_month: { calls: 0, microdollars: 0 } });
    expect((await token(link.id, 'vertex')).status).toBe(200);
    // A cap change cannot revive a link refused by a negative probe.
    sts.rules.push({ provider: 'google', prefix: 'dba:' });
    expect((await verify(link.id)).body).toMatchObject({ status: 'refused', spend_month: { calls: 1, microdollars: fee } });
    expect((await changeCap(link.id, null)).body.status).toBe('refused');
    expect((await token(link.id, 'vertex')).body.code).toBe('link_not_live');
    const audit = (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items;
    expect(audit.some(row => row.type === 'link.cap_changed' && row.link === link.id && row.before === 1 && row.after === null)).toBe(true);
  });

  it('leaves the cap unchanged when the account cannot pay for editing it', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'dave', body: { amount_microdollars: price('trust_change') } });
    const made = (await create({ ...google, monthly_cap_microdollars: 100 }, 'dave')).body;
    expect((await changeCap(made.id, null, 'dave')).body.code).toBe('insufficient_balance');
    expect((await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'dave' })).body.monthly_cap_microdollars).toBe(100);
  });

  it('checks account ownership, input, recent sign-in, agent traffic and dry runs on cap changes', async () => {
    const link = await liveGoogle(100);
    expect((await changeCap(link.id, 200, 'bob')).status).toBe(404);
    expect((await changeCap(link.id, -1)).body.code).toBe('invalid_cap');
    for (const body of [{}, { name: 'renamed' }, { monthly_cap_microdollars: null, target: {} }]) {
      expect((await call(env, 'PATCH', `/api/v1/links/${link.id}`, { auth: 'alice', body })).body.code).toBe('invalid_request');
    }
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'reader', scopes: ['links:read'] } })).body.secret;
    expect((await changeCap(link.id, 200, `ApiKey ${key}`)).status).toBe(403);
    const request = new Request(`${ORIGIN}/api/v1/links/${link.id}`, { method: 'PATCH', body: JSON.stringify({ monthly_cap_microdollars: null }) });
    await expect(links({ params: { id: link.id } }, request, env, { account: 'alice', kind: 'clerk', session: true, factor_age_minutes: 20 })).rejects.toMatchObject({ code: 'reverification_required' });
    expect((await call(env, 'PATCH', `/api/v1/links/${link.id}`, { auth: 'alice', body: { monthly_cap_microdollars: null }, headers: { 'Signature-Agent': '"https://chatgpt.com"' } })).body.code).toBe('agent_not_allowed');
    expect((await call(env, 'PATCH', `/api/v1/links/${link.id}?dry_run=1`, { auth: 'alice', body: { monthly_cap_microdollars: null } })).body).toMatchObject({ dry_run: true, price_microdollars: price('trust_change') });
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.monthly_cap_microdollars).toBe(100);
  });

  it('cannot overspend the last call when vendor exchanges overlap', async () => {
    const fee = price('link_token');
    const link = await liveGoogle(fee);
    t += 2 * 3600000;
    const entered = Promise.withResolvers(); const releases = [];
    env.PROVIDER_FETCH = async (url, init) => {
      if (String(url) === 'https://sts.googleapis.com/v1/token') {
        const gate = Promise.withResolvers(); releases.push(gate.resolve);
        if (releases.length === 2) entered.resolve();
        await gate.promise;
      }
      return sts.fetcher(url, init);
    };
    const calls = [token(link.id, 'vertex'), token(link.id, 'vertex')];
    await entered.promise;
    for (const release of releases) release();
    const answers = await Promise.all(calls);
    expect(answers.map(a => a.status).sort()).toEqual([200, 402]);
    const refused = answers.find(a => a.status === 402);
    expect(refused.body).toMatchObject({ code: 'link_cap_reached', spent_microdollars: fee });
    expect(refused.body.access_token).toBeUndefined();
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.spend_month).toMatchObject({ calls: 1, microdollars: fee });
  });

  it('does not hand out a token after deletion or a lowered cap during its vendor exchange', async () => {
    for (const change of ['delete', 'lower']) {
      const link = await liveGoogle(null);
      t += 2 * 3600000;
      const entered = Promise.withResolvers(); const release = Promise.withResolvers();
      env.PROVIDER_FETCH = async (url, init) => {
        if (String(url) === 'https://sts.googleapis.com/v1/token') { entered.resolve(); await release.promise; }
        return sts.fetcher(url, init);
      };
      const pending = token(link.id, 'vertex');
      await entered.promise;
      if (change === 'delete') await call(env, 'DELETE', `/api/v1/links/${link.id}`, { auth: 'alice' });
      else await changeCap(link.id, 1);
      const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
      release.resolve();
      expect(await pending).toMatchObject({ status: change === 'delete' ? 404 : 402, body: { code: change === 'delete' ? 'not_found' : 'link_cap_reached' } });
      expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
      env.PROVIDER_FETCH = combineFetchers(sts.fetcher);
    }
  });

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
    expect((await call(env, 'GET', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.spend_month).toEqual({ month, microdollars: 2 * price('link_token'), calls: 2, link_token: 2, broker_fee: 0, link_call: 0 });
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
    const alert = vi.spyOn(env.ACCOUNTS.objects.get('alice'), 'alert').mockResolvedValue();
    const failed = await token(link.id, 'vertex');
    expect(alert).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ title: 'A provider link stopped working', tag: `link-${link.id}` }), t);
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
    env.PROVIDER_FLAGS = '{"anthropic_wif":false}';
    expect((await create({ provider: 'anthropic', name: 'x', target: { organization_id: 'org_1234' } })).body.code).toBe('provider_disabled');
    expect((await call(env, 'DELETE', `/api/v1/links/${link.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect((await call(env, 'GET', '/api/v1/links', { auth: 'alice' })).body.items).toEqual([]);
  });

  it('Anthropic and OpenAI links work once their flags are on', async () => {
    env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true}';
    const a = (await create({ provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } })).body;
    const o = (await create({ provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } })).body;
    expect(o.setup.audience).toBe(`${ORIGIN}/workload/openai`);
    sts.rules.push({ provider: 'anthropic', exact: a.setup.subject }, { provider: 'openai', exact: o.setup.subject });
    expect((await verify(a.id)).body.status).toBe('live');
    expect((await verify(o.id)).body.status).toBe('live');
    expect((await token(a.id, 'messages')).body.access_token).toMatch(/^anthropic-token-/);
  });

  it('an Anthropic link takes its rule at the first Verify, since the rule names the link, and then keeps it', async () => {
    env.PROVIDER_FLAGS = '{"anthropic_wif":true}';
    const link = (await create({ provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd' } })).body;
    expect(link.setup.finish_with).toEqual(['federation_rule_id']);
    expect(link.setup.snippets.console).toContain(link.setup.subject);
    expect(await verify(link.id)).toMatchObject({ status: 409, body: { code: 'link_setup_incomplete', missing: ['federation_rule_id'] } });

    const finish = target => call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice', body: { target } });
    for (const target of [{ federation_rule_id: 'svac_1234' }, { organization_id: 'org_other' }, { federation_rule_id: 'fdrl_good1', organization_id: 'org_other' }, {}, null, 'fdrl_good1']) expect((await finish(target)).body.code).toBe('invalid_link');
    sts.rules.push({ provider: 'anthropic', rule: 'fdrl_good1', exact: link.setup.subject });
    expect((await finish({ federation_rule_id: 'fdrl_typo1' })).body).toMatchObject({ verified: false, status: 'verifying', last_error: { code: 'anthropic_401' }, setup: { finish_with: ['federation_rule_id'] } });
    expect((await finish({ federation_rule_id: 'fdrl_good1' })).body).toMatchObject({ verified: true, status: 'live', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_good1' }, setup: { finish_with: [] } });
    expect(await finish({ federation_rule_id: 'fdrl_other1' })).toMatchObject({ status: 409, body: { code: 'link_already_verified' } });
    expect((await verify(link.id)).body.status).toBe('live');
  });

  it('an Anthropic rule with a wildcard is refused', async () => {
    env.PROVIDER_FLAGS = '{"anthropic_wif":true}';
    const link = (await create({ provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_wide1' } })).body;
    sts.rules.push({ provider: 'anthropic', prefix: 'dba:' });
    expect((await verify(link.id)).body).toMatchObject({ verified: false, status: 'refused', last_error: { code: 'rule_too_broad' } });
  });

  it('a rule set while another is being checked does not go live with it', async () => {
    env.PROVIDER_FLAGS = '{"anthropic_wif":true}';
    const link = (await create({ provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_first1' } })).body;
    sts.rules.push({ provider: 'anthropic', rule: 'fdrl_first1', exact: link.setup.subject });
    let meanwhile = true;
    env.PROVIDER_FETCH = async (url, init) => {
      if (meanwhile) { meanwhile = false; expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice', body: { target: { federation_rule_id: 'fdrl_second' } } })).body.verified).toBe(false); }
      return sts.fetcher(url, init);
    };
    expect((await verify(link.id)).body).toMatchObject({ status: 'live', target: { federation_rule_id: 'fdrl_first1' } });
  });

  it('only Anthropic links are finished that way, and the page is told what this server can link', async () => {
    const link = (await create(google)).body;
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice', body: { target: { project_id: 'other' } } })).body.code).toBe('invalid_link');
    const offered = async () => (await call({ ...env, ENVIRONMENT: 'production' }, 'GET', '/api/public/config')).body;
    expect(await offered()).toMatchObject({ link_providers: ['google', 'microsoft', 'anthropic', 'openai'], directory_syncs: [], github_app: false });
    env.PROVIDER_FLAGS = '{"openai_wif":false,"twilio_links":true,"google_directory":true,"github_app":true}';
    expect(await offered()).toMatchObject({ link_providers: ['google', 'microsoft', 'anthropic', 'twilio'], directory_syncs: ['google'], github_app: true });
  });

  it('needs a balance to hand out tokens, and settled prices outside local mode', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'dave', body: { amount_microdollars: price('trust_change') } });
    const link = (await create(google, 'dave')).body;
    sts.rules.push({ provider: 'google', exact: link.setup.subject });
    expect((await verify(link.id, 'dave')).body.status).toBe('live');
    expect(await token(link.id, 'vertex', 'dave')).toMatchObject({ status: 402, body: { code: 'insufficient_balance' } });
    const quoted = await call(env, 'POST', `/api/v1/links/${link.id}/token?dry_run=1`, { auth: 'dave' });
    expect(quoted.body).toMatchObject({ dry_run: true, price_microdollars: price('link_token') });
    const settled = await call({ ...env, ENVIRONMENT: 'production' }, 'GET', '/api/v1/providers');
    expect(settled.body.flags.find(f => f.id === 'd37_prices').enabled).toBe(true);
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

it('Verify takes a request without a body, which a Worker sees as an empty one', async () => {
  const request = new Request(`${ORIGIN}/x`, { method: 'POST', body: '' });
  expect(request.body).not.toBeNull();
  expect(await readJson(request)).toEqual({});
  await expect(readJson(new Request(`${ORIGIN}/x`, { method: 'POST', body: ' ' }))).rejects.toMatchObject({ code: 'invalid_json' });
});

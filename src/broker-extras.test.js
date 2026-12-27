import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { cleanRealtimeRequest, cleanUsageQuery, cleanAzureUsageQuery } from './api/broker-extras.js';

// task B17 VX10: OpenAI Realtime ephemeral client secrets (OA11), Anthropic organization
// usage/cost report reads (AN §11.2) and Azure Cost Management spend reads (MS11 §16.3)
// on the shared broker core.

let env; let sts; let vendorCalls; let vendorAnswer;
beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  vendorCalls = [];
  vendorAnswer = (url) => {
    if (url.includes('realtime')) return Response.json({ value: 'ek_test_ephemeral', expires_at: 1795020000 });
    if (url.includes('management.azure.com/subscriptions?')) return Response.json({ value: [{ subscriptionId: '33333333-3333-4333-8333-333333333333' }] });
    if (url.includes('Microsoft.CostManagement/query')) return Response.json({ properties: { columns: [{ name: 'PreTaxCost' }, { name: 'Currency' }], rows: [[12.34, 'USD']] } });
    return Response.json({ data: [{ starting_at: '2026-12-01T00:00:00Z', results: [{ uncached_input_tokens: 120 }] }], has_more: false });
  };
  const fake = async (url, init) => {
    const u = String(url);
    if (!u.startsWith('https://api.openai.com/v1/realtime/client_secrets')
      && !u.startsWith('https://api.anthropic.com/v1/organizations/')
      && !u.startsWith('https://management.azure.com/subscriptions')) return null;
    vendorCalls.push({ url: u, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    return vendorAnswer(u);
  };
  env.PROVIDER_FETCH = combineFetchers(fake, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveOpenaiLink(operations = ['responses', 'realtime']) {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'openai', name: 'OpenAI', operations, target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } } })).body;
  sts.rules.push({ provider: 'openai', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link;
}

async function liveAnthropicLink(operations = ['messages', 'usage']) {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'anthropic', name: 'Claude', operations, target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } } })).body;
  sts.rules.push({ provider: 'anthropic', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link;
}

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('OpenAI Realtime client secrets (VX10/OA11)', () => {
  const start = { expires_after: { seconds: 90 }, session: { type: 'realtime', model: 'gpt-realtime', max_output_tokens: 500, output_modalities: ['audio'] } };

  it('mints an ephemeral secret with per-account OpenAI-Safety-Identifier and fits broker_fee counts', async () => {
    const link = await liveOpenaiLink();
    const before = await balance();
    const m = meter(env);
    const res = await call(env, 'POST', '/api/v1/openai/realtime/client_secrets', { auth: 'alice', body: start });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(res.status).toBe(200);
    expect(res.body.value).toBe('ek_test_ephemeral');
    expect(res.headers.get('DBA-Link')).toBe(link.id);
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(price('broker_fee'));
    expect(await balance()).toBe(before - price('broker_fee'));
    expect(vendorCalls[0].headers['OpenAI-Safety-Identifier']).toMatch(/^dba_[0-9a-f]{32}$/);
    expect(vendorCalls[0].headers['OpenAI-Safety-Identifier']).not.toContain('alice');
    expect(vendorCalls[0].body).toEqual({ expires_after: { anchor: 'created_at', seconds: 90 }, session: start.session });
  });

  it('enforces openai-realtime/<model> grants, output caps, tools and link pinning before charging', async () => {
    const link = await liveOpenaiLink();
    const device = await newDevice();
    const cred = (await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['openai-realtime/gpt-realtime*'], limits: { max_output_tokens: 500, links: [link.id], tools: ['function:lookup'] } }]
    })).approve.body.credential;
    const asDevice = async body => {
      for (let nonce = null, i = 0; ; i++) {
        const answer = await call(env, 'POST', '/api/v1/openai/realtime/client_secrets', { headers: await device.headers('POST', '/api/v1/openai/realtime/client_secrets', cred, nonce), body });
        nonce = answer.headers.get('DPoP-Nonce');
        if (!(answer.status === 401 && nonce && i < 3)) return answer;
      }
    };
    const before = await balance();
    expect(await asDevice({ ...start, session: { ...start.session, max_output_tokens: 'inf' } })).toMatchObject({ status: 403, body: { code: 'output_limit_exceeded' } });
    expect(await asDevice({ ...start, session: { ...start.session, tools: [{ type: 'function', name: 'other' }] } })).toMatchObject({ status: 403, body: { code: 'tools_not_granted' } });
    expect(await asDevice({ ...start, session: { ...start.session, model: 'other-model' } })).toMatchObject({ status: 403, body: { code: 'model_not_granted' } });
    expect(await balance()).toBe(before);
    expect((await asDevice({ ...start, session: { ...start.session, tools: [{ type: 'function', name: 'lookup' }] } })).status).toBe(200);
  });

  it('validates TTL ≤ 120 s, session fields and dry_run before charging', async () => {
    expect((await call(env, 'POST', '/api/v1/openai/realtime/client_secrets?dry_run=1', { auth: 'alice', body: start })).body).toMatchObject({ dry_run: true, price_microdollars: price('broker_fee') });
    expect(() => cleanRealtimeRequest({ ...start, expires_after: { seconds: 121 } })).toThrow(/10 to 120/);
    expect(() => cleanRealtimeRequest({ ...start, expires_after: { seconds: 5 } })).toThrow(/10 to 120/);
    expect(() => cleanRealtimeRequest({ ...start, session: { ...start.session, type: 'other' } })).toThrow(/session\.type/);
    expect(() => cleanRealtimeRequest({ ...start, session: { ...start.session, tracing: 'auto' } })).toThrow(/Unsupported session members/);
    expect(() => cleanRealtimeRequest({ ...start, extra: 1 })).toThrow(/Unknown members/);
  });
});

describe('Anthropic usage & cost reports on links (VX10)', () => {
  it('fetches messages usage and cost reports through an Anthropic link with the usage operation', async () => {
    const link = await liveAnthropicLink();
    const before = await balance();
    const m = meter(env);
    const usage = await call(env, 'GET', `/api/v1/claude/usage?starting_at=2026-12-01T00:00:00Z&bucket_width=1d&group_by=model&limit=7&link=${link.id}`, { auth: 'alice' });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(usage.status).toBe(200);
    expect(usage.body.data[0].results[0].uncached_input_tokens).toBe(120);
    expect(vendorCalls[0].url).toBe('https://api.anthropic.com/v1/organizations/usage_report/messages?starting_at=2026-12-01T00%3A00%3A00Z&bucket_width=1d&group_by%5B%5D=model&limit=7');
    expect(await balance()).toBe(before - price('broker_fee'));

    const cost = await call(env, 'GET', '/api/v1/claude/usage?report=cost&starting_at=2026-12-01T00:00:00Z&ending_at=2026-12-02T00:00:00Z&group_by=workspace_id', { auth: 'alice' });
    expect(cost.status).toBe(200);
    expect(vendorCalls[1].url).toBe('https://api.anthropic.com/v1/organizations/cost_report?starting_at=2026-12-01T00%3A00%3A00Z&ending_at=2026-12-02T00%3A00%3A00Z&group_by%5B%5D=workspace_id');
  });

  it('requires links:read, an Anthropic link with the usage operation, and valid query parameters', async () => {
    await liveAnthropicLink(['messages']);
    expect((await call(env, 'GET', '/api/v1/claude/usage?starting_at=2026-12-01T00:00:00Z', { auth: 'alice' })).body.code).toBe('no_payer');
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'no-links', scopes: ['account:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/claude/usage?starting_at=2026-12-01T00:00:00Z', { auth: `ApiKey ${key}` })).status).toBe(403);
    expect(() => cleanUsageQuery(new URLSearchParams(''))).toThrow(/starting_at/);
    expect(() => cleanUsageQuery(new URLSearchParams('report=cost&starting_at=2026-12-01T00:00:00Z&bucket_width=1h'))).toThrow(/bucket_width/);
    expect(() => cleanUsageQuery(new URLSearchParams('starting_at=2026-12-01T00:00:00Z&extra=1'))).toThrow(/Unknown query parameter/);
  });
});

describe('Azure Cost Management spend reports on links (VX10/MS11)', () => {
  const TENANT = '11111111-1111-4111-8111-111111111111';
  const CLIENT = '22222222-2222-4222-8222-222222222222';
  const SUB = '33333333-3333-4333-8333-333333333333';

  async function liveAzureLink({ kinds = ['foundry', 'management'], subscription_id = SUB, foundry_resource = 'my-foundry' } = {}) {
    const target = { tenant_id: TENANT, client_id: CLIENT, ...(subscription_id ? { subscription_id } : {}), ...(foundry_resource ? { foundry_resource } : {}) };
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { provider: 'microsoft', name: 'Azure', kinds, target } })).body;
    sts.rules.push({ provider: 'microsoft', tenant: TENANT, client_id: CLIENT, exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    vendorCalls.length = 0;
    return link;
  }

  it('queries MonthToDate Foundry cost and custom-range subscription cost within broker_fee counts', async () => {
    const link = await liveAzureLink();
    const before = await balance();
    const m = meter(env);
    const res = await call(env, 'GET', `/api/v1/azure/usage?granularity=Daily&group_by=ServiceName&link=${link.id}`, { auth: 'alice' });
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites);
    expect(res.status).toBe(200);
    expect(res.body.properties.rows).toEqual([[12.34, 'USD']]);
    expect(vendorCalls[0].url).toBe(`https://management.azure.com/subscriptions/${SUB}/providers/Microsoft.CostManagement/query?api-version=2023-11-01`);
    expect(vendorCalls[0].body).toMatchObject({
      type: 'ActualCost',
      timeframe: 'MonthToDate',
      dataset: {
        granularity: 'Daily',
        grouping: [{ type: 'Dimension', name: 'ServiceName' }],
        filter: { dimensions: { name: 'ResourceId', operator: 'Contains', values: ['my-foundry'] } }
      }
    });
    expect(await balance()).toBe(before - price('broker_fee'));

    const custom = await call(env, 'GET', '/api/v1/azure/usage?scope=subscription&starting_at=2026-12-01T00:00:00Z&ending_at=2026-12-02T00:00:00Z', { auth: 'alice' });
    expect(custom.status).toBe(200);
    expect(vendorCalls[1].body).toMatchObject({
      timeframe: 'Custom',
      timePeriod: { from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' }
    });
    expect(vendorCalls[1].body.dataset.filter).toBeUndefined();
  });

  it('requires links:read, management operation with subscription_id, and valid query parameters', async () => {
    await liveAzureLink({ kinds: ['foundry'], subscription_id: undefined });
    expect((await call(env, 'GET', '/api/v1/azure/usage', { auth: 'alice' })).body.code).toBe('no_payer');
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'no-links', scopes: ['account:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/azure/usage', { auth: `ApiKey ${key}` })).status).toBe(403);
    expect(() => cleanAzureUsageQuery(new URLSearchParams('ending_at=2026-12-02T00:00:00Z'))).toThrow(/starting_at/);
    expect(() => cleanAzureUsageQuery(new URLSearchParams('starting_at=2026-12-02T00:00:00Z&ending_at=2026-12-01T00:00:00Z'))).toThrow(/after starting_at/);
    expect(() => cleanAzureUsageQuery(new URLSearchParams('group_by=ServiceName&group_by=ResourceId&group_by=MeterCategory'))).toThrow(/at most 2/);
    expect(() => cleanAzureUsageQuery(new URLSearchParams('granularity=Hourly'))).toThrow(/granularity/);
    expect(() => cleanAzureUsageQuery(new URLSearchParams('extra=1'))).toThrow(/Unknown query parameter/);
  });
});

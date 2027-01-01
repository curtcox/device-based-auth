import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, meter, ORIGIN, requestToken } from '../test-utils/env.js';
import { sha256b64u, decodeJws } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { GATEWAY_SITE_TOOLS } from './services/gateway.js';
import { buildGatewayTools } from '../scripts/gateway-tools.mjs';
import { readFileSync } from 'node:fs';

// task B17 VX8 (the gateway connector /mcp/all, AN3/OA3) and VX9 (agent keys, AN5/OA5).

const CLIENT = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const GATEWAY = `${ORIGIN}/mcp/all`;
const verifier = 'v'.repeat(50);
let env; let siteCalls; let siteAnswer;

beforeEach(async () => {
  clearCimdCache();
  env = await testEnv();
  env.CIMD_FETCH = async url => String(url) === CLIENT ? Response.json({ client_id: CLIENT, redirect_uris: [CALLBACK] }) : new Response('nope', { status: 404 });
  siteCalls = [];
  siteAnswer = body => Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `${body.params.name} ok` }], isError: false } });
  env.GATEWAY_FETCH = async (url, init) => { const body = JSON.parse(init.body); siteCalls.push({ url, auth: init.headers.Authorization, body }); return siteAnswer(body); };
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

async function connect(scope, owner = 'alice', chosen = {}) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: owner, body: { client_id: CLIENT, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: GATEWAY, approve: true, ...(scope ? { scope } : {}), ...chosen } });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const tokens = await requestToken(env, { grant_type: 'authorization_code', code, client_id: CLIENT, redirect_uri: CALLBACK, code_verifier: verifier, resource: GATEWAY });
  expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
  return tokens.body;
}
let nextId = 1;
async function rpc(token, method, params) {
  const response = await worker.fetch(new Request(GATEWAY, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params ? { params } : {}) }) }), env);
  return { status: response.status, headers: response.headers, body: await response.json() };
}
const callTool = (token, name, args = {}) => rpc(token, 'tools/call', { name, arguments: args }).then(r => r.body.result ?? r.body);

describe('gateway connector (VX8)', () => {
  it('names itself to MCP clients and asks for a token', async () => {
    const meta = await call(env, 'GET', '/.well-known/oauth-protected-resource/mcp/all');
    expect(meta.body).toMatchObject({ resource: GATEWAY, authorization_servers: [ORIGIN] });
    expect(meta.body.scopes_supported).toContain('hashbin:content:write');
    const anonymous = await rpc(null, 'initialize');
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('WWW-Authenticate')).toBe(`Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp/all"`);
    const described = await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(CLIENT)}&resource=${encodeURIComponent(GATEWAY)}`);
    expect(described.body.connector).toMatchObject({ gateway: true });
    expect(described.body.connector.actions['cronly:run']).toMatch(/^cronly.org: /);
  });

  it('one consent reaches every site; calls go through with a 5-minute token for one site', async () => {
    const tokens = await connect();
    expect(decodeJws(tokens.access_token).payload).toMatchObject({ aud: GATEWAY, sub: 'alice', client_id: CLIENT });
    expect((await rpc(tokens.access_token, 'initialize')).body.result.serverInfo.name).toBe('devicebasedauth-gateway');
    // No event subscriptions: nothing here could deliver to one (^mcp-events-withdraw), so none is offered or charged for.
    expect((await rpc(tokens.access_token, 'initialize')).body.result.capabilities).not.toHaveProperty('events');
    const funds = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const unspent = await funds();
    for (const method of ['server/discover', 'events/list', 'events/subscribe']) expect((await rpc(tokens.access_token, method, {})).body.error.code, method).toBe(-32601);
    expect(await funds()).toBe(unspent);
    const tools = (await rpc(tokens.access_token, 'tools/list')).body.result.tools;
    const listed = tools.map(t => t.name);
    // A site's output schemas come with its tools: the gateway passes structuredContent on as it came.
    const published = JSON.parse(readFileSync('spec/tools/subetha.us.json', 'utf8')).tools.find(t => t.name === 'publish').outputSchema;
    expect(published).toMatchObject({ type: 'object' });
    expect(tools.find(t => t.name === 'subetha_publish').outputSchema).toEqual(published);
    expect(tools.find(t => t.name === 'explain_setup')).not.toHaveProperty('outputSchema');
    expect(listed).toEqual(['explain_setup', 'quote_plan', 'joined_balances', ...GATEWAY_SITE_TOOLS.map(t => t.name)]);
    expect(listed).toContain('hashbin_balance');
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const m = meter(env);
    const result = await callTool(tokens.access_token, 'hashbin_balance');
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.gateway_call.doRequests);
    expect(result).toEqual({ content: [{ type: 'text', text: 'balance ok' }], isError: false });
    expect(siteCalls).toHaveLength(1);
    expect(siteCalls[0].url).toBe('https://hashbin.org/mcp');
    expect(siteCalls[0].body).toMatchObject({ method: 'tools/call', params: { name: 'balance', arguments: {} } });
    const site = decodeJws(siteCalls[0].auth.slice(7)).payload;
    expect(site).toMatchObject({ aud: ['hashbin.org'], acct: 'alice', svc: 'connector', client_id: CLIENT });
    expect(site.exp - site.iat).toBe(300);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('gateway_call'));
    const setup = await callTool(tokens.access_token, 'explain_setup');
    expect(setup.structuredContent.sites.map(s => s.site)).toEqual(['hashbin.org', 'cronly.org', 'subetha.us']);
  });

  it('a narrower consent lists and reaches only its sites; refresh keeps the gateway; revoke ends it', async () => {
    const tokens = await connect('cronly:read hashbin:content:write');
    expect(tokens.scope.split(' ').sort()).toEqual(['cronly:read', 'hashbin:content:write']);
    const listed = (await rpc(tokens.access_token, 'tools/list')).body.result.tools.map(t => t.name);
    expect(listed.some(n => n.startsWith('subetha_'))).toBe(false);
    expect((await rpc(tokens.access_token, 'tools/call', { name: 'subetha_list_topics', arguments: {} })).status).toBe(403);
    expect(siteCalls).toHaveLength(0);
    const refreshed = await requestToken(env, { grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: CLIENT, resource: GATEWAY });
    expect(refreshed.status).toBe(200);
    expect(decodeJws(refreshed.body.access_token).payload.aud).toBe(GATEWAY);
    expect((await requestToken(env, { grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id: CLIENT, resource: 'https://hashbin.org/mcp' })).status).toBe(400);
    const cid = decodeJws(tokens.access_token).payload.cid;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' })).status).toBe(200);
    expect((await rpc(refreshed.body.access_token, 'tools/list')).status).toBe(401);
    expect((await connect('nothing:here').catch(() => null))).toBeNull();
  });

  it('a tool the consent did not cover answers a step-up challenge, charged nothing; re-consent lets it through', async () => {
    const tokens = await connect('cronly:read');
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const refused = await rpc(tokens.access_token, 'tools/call', { name: 'cronly_run_job', arguments: { job: 'j1' } });
    expect(refused.status).toBe(403);
    expect(refused.headers.get('WWW-Authenticate')).toBe(`Bearer error="insufficient_scope", scope="cronly:read cronly:run", resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp/all", error_description="cronly_run_job needs cronly:run"`);
    // A site the consent did not reach at all: the same, naming that site's action.
    expect((await rpc(tokens.access_token, 'tools/call', { name: 'hashbin_balance' })).headers.get('WWW-Authenticate')).toContain('scope="cronly:read hashbin:balance:read"');
    expect(siteCalls).toHaveLength(0);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
    const widened = await connect('cronly:read cronly:run');
    expect((await callTool(widened.access_token, 'cronly_run_job', { job: 'j1' })).isError).toBe(false);
  });

  it('connects without registering apps when no website is named, and without a site left with nothing', async () => {
    expect((await connect('cronly:read hashbin:apps:register')).scope).toBe('cronly:read');
    const named = await connect('cronly:read hashbin:apps:register', 'alice', { app_websites: ['https://you.example'] });
    expect(named.scope.split(' ').sort()).toEqual(['cronly:read', 'hashbin:apps:register']);
    expect((await callTool(named.access_token, 'hashbin_register_app', { app_name: 'Todo', redirect_uris: ['https://you.example/'] })).isError).toBe(false);
  });

  it('joined_balances asks each granted balance tool, charges one gateway call each and says why others were not asked', async () => {
    const tokens = await connect('hashbin:balance:read cronly:account:read subetha:publish');
    siteAnswer = body => Response.json({ jsonrpc: '2.0', id: body.id, result: body.params.name === 'balance' && siteCalls.at(-1).url.includes('hashbin')
      ? { content: [{ type: 'text', text: '{"balance_microdollars":5}' }], isError: false }
      : { content: [{ type: 'text', text: '{"error":"down for maintenance"}' }], isError: true } });
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const answer = (await callTool(tokens.access_token, 'joined_balances')).structuredContent;
    expect(siteCalls.map(c => new URL(c.url).host).sort()).toEqual(['cronly.org', 'hashbin.org']);
    expect(answer.sites).toEqual([{ site: 'hashbin.org', balance: { balance_microdollars: 5 } }, { site: 'cronly.org', error: 'down for maintenance' }]);
    expect(answer.not_asked).toEqual([{ site: 'subetha.us', reason: 'the site has no balance tool' }]);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - price('read') - 2 * price('gateway_call'));
    const narrow = await connect('hashbin:content:write', 'bob');
    siteCalls = [];
    expect((await callTool(narrow.access_token, 'joined_balances')).structuredContent.not_asked.map(n => n.reason)).toEqual(['balance read not granted', 'not connected', 'not connected']);
    expect(siteCalls).toHaveLength(0);
  });

  it('quote_plan dry-runs only tools whose catalog says so, totals the plan and charges one gateway call per ask', async () => {
    const runJob = GATEWAY_SITE_TOOLS.find(t => t.site === 'cronly.org' && !t.annotations.readOnlyHint);
    // The sites' catalogs mark the tools that answer the J8 meta.
    expect(GATEWAY_SITE_TOOLS.filter(t => t.dry_run).map(t => t.name).sort()).toEqual(['cronly_prose_to_cron', 'cronly_run_job', 'hashbin_buy_download_allowance', 'hashbin_extend_content', 'hashbin_publish', 'subetha_publish']);
      const tokens = await connect('hashbin:content:write hashbin:balance:read');
      siteAnswer = body => Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'quote' }], structuredContent: { dry_run: true, operation: 'publish', price_microdollars: 10_000, balance_microdollars: 15_000 }, isError: false } });
      const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
      const steps = [
        { tool: 'hashbin_publish', arguments: { content: 'a' } },
        { tool: 'hashbin_publish', arguments: { content: 'b' } },
        { tool: 'hashbin_balance' },
        { tool: runJob.name, arguments: {} },
        { tool: 'explain_setup' },
        { tool: 'nonsense' }
      ];
      const quote = (await callTool(tokens.access_token, 'quote_plan', { steps })).structuredContent;
      expect(siteCalls).toHaveLength(2);
      // The dry runs go out concurrently, so the site sees them in either order.
      expect(siteCalls.map(c => c.body.params).sort((x, y) => x.arguments.content.localeCompare(y.arguments.content))).toEqual(['a', 'b'].map(content => ({ name: 'publish', arguments: { content }, _meta: { 'org.devicebasedauth/dry_run': true } })));
      expect(quote.steps.map(s => s.status)).toEqual(['quoted', 'quoted', 'unquoted', 'not_allowed', 'quoted', 'unknown_tool']);
      expect(quote.steps[3].reason).toBe('this connection does not reach cronly.org');
      expect(quote.sites).toEqual([{ site: 'hashbin.org', price_microdollars: 20_000, balance_microdollars: 15_000, sufficient: false }]);
      expect(quote.dba_microdollars).toBe(4 * price('gateway_call') + price('read'));
      expect(quote.total_microdollars).toBe(quote.dba_microdollars + 20_000);
      expect(quote.complete).toBe(false);
      expect(quote.quote_cost_microdollars).toBe(price('read') + 2 * price('gateway_call'));
      expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before - quote.quote_cost_microdollars);

      // A site that answers without the dry-run marker did not quote; bad plans are tool errors.
      siteCalls = [];
      siteAnswer = body => Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'published' }], isError: false } });
      expect((await callTool(tokens.access_token, 'quote_plan', { steps: [steps[0]] })).structuredContent.steps[0]).toMatchObject({ status: 'unquoted', reason: 'hashbin.org did not answer with a quote' });
      const bad = await callTool(tokens.access_token, 'quote_plan', { steps: [] });
      expect(bad.isError).toBe(true);
      expect(JSON.parse(bad.content[0].text).code).toBe('invalid_plan');
  });

  it('caps result size, reads event streams and reports unreachable sites as tool errors', async () => {
    const tokens = await connect();
    siteAnswer = () => new Response('x'.repeat(200_000), { headers: { 'Content-Type': 'application/json' } });
    expect((await callTool(tokens.access_token, 'cronly_list_jobs')).content[0].text).toMatch(/more than 120000 characters/);
    siteAnswer = body => new Response(`event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'streamed' }] } })}\n\n`, { headers: { 'Content-Type': 'text/event-stream' } });
    expect((await callTool(tokens.access_token, 'cronly_list_jobs')).content[0].text).toBe('streamed');
    siteAnswer = () => { throw new Error('down'); };
    expect(await callTool(tokens.access_token, 'cronly_list_jobs')).toMatchObject({ isError: true });
    expect((await rpc(tokens.access_token, 'tools/call', { name: 'nope' })).body.error.code).toBe(-32602);
  });

  it('is off when d37_prices is turned off', async () => {
    const tokens = await connect();
    env.ENVIRONMENT = 'production'; env.PROVIDER_FLAGS = '{"d37_prices":false}';
    const answer = await rpc(tokens.access_token, 'tools/list');
    expect(answer.status).toBe(503);
  });

  it('serves permission policies generated from the annotations; its tool list matches the catalogs', async () => {
    const managed = (await call(env, 'GET', '/api/v1/gateway/policy?host=managed-agents')).body;
    expect(managed.tools.hashbin_balance).toBe('always_allow');
    expect(managed.tools.cronly_run_job).toBe('auto');
    const codex = (await call(env, 'GET', '/api/v1/gateway/policy?host=codex')).body;
    expect(codex.enabled_tools).toContain('subetha_publish');
    expect((await call(env, 'GET', '/api/v1/gateway/policy?host=responses')).body.require_approval.never.tool_names).toContain('explain_setup');
    const foundry = (await call(env, 'GET', '/api/v1/gateway/policy?host=foundry')).body;
    expect(foundry.require_approval.never).toContain('hashbin_balance');
    expect(foundry.require_approval.always).toContain('cronly_apply_change');
    expect(foundry.allowed_tools).not.toContain('cronly_apply_change');
    const adk = (await call(env, 'GET', '/api/v1/gateway/policy?host=adk')).body;
    expect(adk.tool_filter).toContain('hashbin_balance');
    expect(adk.tool_filter).not.toContain('subetha_publish');
    expect(adk.write_tools).toContain('subetha_publish');
    expect(adk.destructive_tools).toContain('cronly_apply_change');
    expect((await call(env, 'GET', '/api/v1/gateway/policy?host=x')).status).toBe(400);
    expect(readFileSync('src/services/gateway-tools.js', 'utf8')).toBe(buildGatewayTools(site => JSON.parse(readFileSync(`spec/tools/${site}.json`, 'utf8'))));
  });
});

describe('which site tools the gateway offers', () => {
  const tool = (name, readOnlyHint, scopes = ['publish']) => ({ name, annotations: { readOnlyHint }, securitySchemes: [{ type: 'oauth2', scopes }] });
  const build = (...tools) => () => buildGatewayTools(site => ({ tools: site === 'subetha.us' ? tools : [] }));

  it("offers SubEtha's settings to read, and none to change", () => {
    const offered = GATEWAY_SITE_TOOLS.map(t => t.name);
    expect(offered).toEqual(expect.arrayContaining(['subetha_list_topics', 'subetha_get_trace', 'subetha_list_endpoints', 'subetha_list_subscriptions', 'subetha_list_tokens', 'subetha_get_report_settings']));
    expect(offered.filter(name => /^subetha_(create|update|delete|verify|revoke|set)_/.test(name))).toEqual([]);
  });

  it('offers every Hashbin tool', () => {
    const catalog = JSON.parse(readFileSync('spec/tools/hashbin.org.json', 'utf8'));
    const offered = GATEWAY_SITE_TOOLS.filter(t => t.site === 'hashbin.org').map(t => t.tool);
    expect(catalog.tools.map(t => t.name).filter(name => !offered.includes(name))).toEqual([]);
  });

  it('stops at a tool that changes something until someone decides on it', () => {
    expect(build(tool('publish', false), tool('new_read', true), tool('create_token', false))()).toContain('subetha_new_read');
    expect(build(tool('publish', false), tool('create_token', false))()).not.toContain('create_token');
    expect(build(tool('drop_everything', false))).toThrow(/subetha\.us: decide .* drop_everything/);
  });

  it('stops at a tool whose action no connection can be granted', () => {
    expect(build(tool('new_read', true, ['subetha:nothing']))).toThrow(/new_read needs subetha:nothing/);
  });
});

describe('agent keys (VX9)', () => {
  const create = (body, auth = 'alice') => call(env, 'POST', '/api/v1/agent-keys', { auth, body });

  it('registers apps only on the websites named with the key', async () => {
    const actions = ['hashbin:apps:read', 'hashbin:apps:register'];
    for (const body of [{}, { app_websites: [] }]) expect((await create({ name: 'x', actions, ...body })).body.code).toBe('app_websites_required');
    for (const bad of ['https://you.example/', 'https://you.example/app', 'http://you.example', 'https://*', '*', 'shared:https://you.example']) {
      expect((await create({ name: 'x', actions, app_websites: [bad] })).body.code, bad).toBe('invalid_app_websites');
    }
    expect((await create({ name: 'x', actions: ['hashbin:apps:read'], app_websites: ['https://you.example'] })).body.code).toBe('invalid_app_websites');
    expect((await create({ name: 'x', actions, app_websites: Array.from({ length: 21 }, (_, i) => `https://a${i}.example`) })).body.code).toBe('invalid_app_websites');
    const key = (await create({ name: 'Registrar', actions, app_websites: ['https://you.example', 'https://you.example'] })).body;
    expect(key).toMatchObject({ actions, app_websites: ['https://you.example'], app_websites_shared: false });
    await callTool(key.key, 'hashbin_register_app', { app_name: 'Todo', redirect_uris: ['https://you.example/'] });
    // Hashbin reads the websites from the grant itself.
    expect(decodeJws(siteCalls[0].auth.slice(7)).payload.grants).toEqual([{ actions: ['hashbin:apps:read'] }, { actions: ['hashbin:apps:register'], resources: ['https://you.example'] }]);
    expect((await callTool(key.key, 'explain_setup')).structuredContent).toMatchObject({ app_websites: ['https://you.example'], app_websites_shared: false });
    const shared = (await create({ name: 'Shared', actions: ['hashbin:apps:register'], app_websites: ['https://you.github.io'], app_websites_shared: true })).body;
    await callTool(shared.key, 'hashbin_register_app', { app_name: 'Todo', redirect_uris: ['https://you.github.io/'] });
    expect(decodeJws(siteCalls[1].auth.slice(7)).payload.grants).toEqual([{ actions: ['hashbin:apps:register'], resources: ['https://you.github.io', 'shared:https://you.github.io'] }]);
  });

  it('a key bound to chosen actions works at the gateway until revoked', async () => {
    const created = await create({ name: 'CI agent', actions: ['cronly:read', 'cronly:run'] });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body).toMatchObject({ name: 'CI agent', sites: ['cronly.org'], actions: ['cronly:read', 'cronly:run'], gateway: GATEWAY, cost_microdollars: price('issue') });
    expect(created.body.key).toMatch(/^dbag_/);
    expect(created.body.expires_at - Math.floor(Date.now() / 1000)).toBeGreaterThan(29 * 86400);
    const key = created.body.key;
    expect((await rpc(key, 'tools/list')).body.result.tools.every(t => !t.name.startsWith('hashbin_'))).toBe(true);
    expect((await callTool(key, 'cronly_run_job', { job: 'j1' })).isError).toBe(false);
    expect(decodeJws(siteCalls[0].auth.slice(7)).payload).toMatchObject({ aud: ['cronly.org'], client_id: `agent-key:${created.body.cid}` });
    const renewed = await call(env, 'POST', `/api/v1/agent-keys/${created.body.cid}/renew`, { auth: 'alice', body: { days: 60 } });
    expect(renewed.body).toMatchObject({ cost_microdollars: price('renew') });
    const listed = await call(env, 'GET', '/api/v1/agent-keys', { auth: 'alice' });
    expect(listed.body.items).toHaveLength(1);
    expect(listed.body.items[0]).toMatchObject({ name: 'CI agent', live: true });
    expect(JSON.stringify(listed.body)).not.toContain('dbag_');
    expect((await call(env, 'DELETE', `/api/v1/credentials/${created.body.cid}`, { auth: 'alice' })).status).toBe(200);
    expect((await rpc(key, 'tools/list')).status).toBe(401);
  });

  it('refuses unknown actions, sign-in, other accounts\' keys and forged keys', async () => {
    expect((await create({ name: 'x', actions: ['dba:credentials:issue'] })).body.code).toBe('invalid_actions');
    expect((await create({ name: 'x', actions: ['hashbin:session'] })).status).toBe(400);
    expect((await create({ name: 'x', actions: ['cronly:read'], days: 365 })).body.code).toBe('invalid_days');
    const created = await create({ name: 'k', actions: ['cronly:read'] });
    const forged = created.body.key.slice(0, -2) + (created.body.key.endsWith('AA') ? 'BB' : 'AA');
    expect((await rpc(forged, 'tools/list')).status).toBe(401);
    expect((await call(env, 'POST', `/api/v1/agent-keys/${created.body.cid}/renew`, { auth: 'bob', body: {} })).status).toBe(404);
    // A key cannot re-authorize: a tool it was not given is a tool error saying what to create.
    const notGiven = await callTool(created.body.key, 'cronly_run_job', { job: 'j1' });
    expect(notGiven.isError).toBe(true);
    expect(JSON.parse(notGiven.content[0].text)).toMatchObject({ code: 'insufficient_scope', missing: ['cronly:run'] });
    expect(siteCalls).toHaveLength(0);
    expect((await create({ name: 'x', actions: ['cronly:read'], monthly_cap_microdollars: 0 })).body.code).toBe('invalid_cap');
    expect((await create({ name: 'x', actions: ['cronly:read'], monthly_cap_microdollars: 1.5 })).body.code).toBe('invalid_cap');
  });

  it('a monthly cap stops site calls (and joined balances) once reached, and can be raised on renewal', async () => {
    const gc = price('gateway_call'); const read = price('read');
    // Room for the listing and two site calls, not a third.
    const created = await create({ name: 'Codex cloud', actions: ['cronly:read', 'cronly:run', 'hashbin:balance:read'], monthly_cap_microdollars: read + 2 * gc + 1 });
    expect(created.body).toMatchObject({ cap_microdollars: read + 2 * gc + 1, spent_this_month_microdollars: 0 });
    const key = created.body.key;
    expect((await rpc(key, 'tools/list')).status).toBe(200);
    expect((await callTool(key, 'cronly_run_job', { job: 'j1' })).isError).toBe(false);
    expect((await callTool(key, 'cronly_run_job', { job: 'j2' })).isError).toBe(false);
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const refused = await callTool(key, 'cronly_run_job', { job: 'j3' });
    expect(refused.isError).toBe(true);
    expect(JSON.parse(refused.content[0].text).code).toBe('agent_key_cap_reached');
    expect((await callTool(key, 'joined_balances')).isError).toBe(true);
    expect(siteCalls).toHaveLength(2);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
    let listed = (await call(env, 'GET', '/api/v1/agent-keys', { auth: 'alice' })).body.items[0];
    expect(listed).toMatchObject({ spent_this_month_microdollars: read + 2 * gc });
    // Raising the cap on renewal lets calls through again; null removes it.
    await call(env, 'POST', `/api/v1/agent-keys/${created.body.cid}/renew`, { auth: 'alice', body: { monthly_cap_microdollars: null } });
    expect((await callTool(key, 'cronly_run_job', { job: 'j3' })).isError).toBe(false);
    listed = (await call(env, 'GET', '/api/v1/agent-keys', { auth: 'alice' })).body.items[0];
    expect(listed.cap_microdollars).toBeNull();
  });

  it('trades for an hour-long token for one site it reaches, charged as a token and counted against its cap', async () => {
    const exchange = (key, body) => worker.fetch(new Request(`${ORIGIN}/api/v1/agent-keys/exchange`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) }, body: JSON.stringify(body) }), env).then(async r => ({ status: r.status, headers: r.headers, body: await r.json() }));
    const created = await create({ name: 'Agents API', actions: ['cronly:read', 'cronly:run'], monthly_cap_microdollars: 2 * price('token') });
    const key = created.body.key;
    const m = meter(env);
    const got = await exchange(key, { site: 'cronly.org' });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    const used = m.read();
    expect(used.doRequests, used.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.token.doRequests);
    expect(used.rowWrites).toBeLessThanOrEqual(OPERATIONS.token.rowWrites);
    expect(got.body).toMatchObject({ token_type: 'Bearer', expires_in: 3600, site: 'cronly.org', resource: 'https://cronly.org/mcp', cost_microdollars: price('token') });
    expect(got.headers.get('Cache-Control')).toBe('no-store');
    const { header, payload } = decodeJws(got.body.access_token);
    expect(header.typ).toBe('at+jwt');
    expect(payload).toMatchObject({ aud: ['cronly.org'], client_id: `agent-key:${created.body.cid}` });
    expect(payload.exp - payload.iat).toBe(3600);
    // The site's MCP URL names it too; a site the key does not reach, or none, is refused free.
    expect((await exchange(key, { resource: 'https://cronly.org/mcp' })).status).toBe(200);
    expect((await exchange(key, { site: 'hashbin.org' })).body.code).toBe('site_not_connected');
    expect((await exchange(key, { site: 'example.com' })).body.code).toBe('invalid_target');
    // Two tokens reached the cap.
    expect((await exchange(key, { site: 'cronly.org' })).body.code).toBe('agent_key_cap_reached');
    // Only agent keys; a forged or revoked one is 401.
    expect((await exchange(null, { site: 'cronly.org' })).status).toBe(401);
    expect((await exchange(key.slice(0, -2) + (key.endsWith('AA') ? 'BB' : 'AA'), { site: 'cronly.org' })).status).toBe(401);
    const gatewayToken = (await connect('cronly:read')).access_token;
    expect((await exchange(gatewayToken, { site: 'cronly.org' })).status).toBe(401);
    await call(env, 'DELETE', `/api/v1/credentials/${created.body.cid}`, { auth: 'alice' });
    expect((await exchange(key, { site: 'cronly.org' })).status).toBe(401);
  });
});


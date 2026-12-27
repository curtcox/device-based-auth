import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { price } from './utils/pricing.js';
import { extractRequestedTools } from './services/broker-tools.js';

// task B17 VX10: per-grant `limits.tools` enforcement across Claude, OpenAI and Gemini,
// plus client-function default and explicit server-tool opt-in for unrestricted callers.

let env; let sts; let vendorCalls;
beforeEach(async () => {
  env = await testEnv();
  env.PROVIDER_FLAGS = '{"anthropic_wif":true,"openai_wif":true}';
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  vendorCalls = [];
  const model = async (url, init) => {
    const u = String(url);
    if (!['https://api.anthropic.com/v1/messages', 'https://api.openai.com/v1/responses'].includes(u) && !u.includes('/publishers/')) return null;
    const body = JSON.parse(init.body); vendorCalls.push({ url: u, body });
    return Response.json({ id: 'ok_1', content: [{ type: 'text', text: 'ok' }] });
  };
  env.PROVIDER_FETCH = combineFetchers(model, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function liveLinks() {
  const configs = {
    anthropic: { provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_abcd', federation_rule_id: 'fdrl_test1234' } },
    openai: { provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_abcd', service_account_id: 'svc_abcd' } },
    google: { provider: 'google', name: 'Vertex', kinds: ['vertex'], target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-east5' } }
  };
  const ids = {};
  for (const [provider, body] of Object.entries(configs)) {
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body })).body;
    sts.rules.push({ provider, exact: link.setup.subject });
    expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
    ids[provider] = link.id;
  }
  return ids;
}

async function callAsDevice(device, cred, path, body, extraHeaders = {}) {
  for (let nonce = null, i = 0; ; i++) {
    const headers = { ...(await device.headers('POST', path, cred, nonce)), ...extraHeaders };
    const answer = await call(env, 'POST', path, { headers, body });
    nonce = answer.headers.get('DPoP-Nonce');
    if (!(answer.status === 401 && nonce && i < 3)) return answer;
  }
}

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

const CLAUDE_BASE = { model: 'claude-haiku-4-5', max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] };
const OPENAI_BASE = { model: 'gpt-5-mini', max_output_tokens: 100, input: 'hi' };
const GEMINI_BASE = { model: 'gemini-2.5-flash', generationConfig: { maxOutputTokens: 100 }, contents: [{ role: 'user', parts: [{ text: 'hi' }] }] };

describe('broker tool permissions (VX10)', () => {
  it('classifies Claude, OpenAI and Gemini tools and fails closed on unknown or remote MCP tools', () => {
    expect(extractRequestedTools('claude', { tools: [{ name: 'calc', input_schema: { type: 'object' } }, { type: 'web_search_20250305', name: 'web_search' }], tool_choice: { type: 'tool', name: 'calc' } }))
      .toEqual(['function:calc', 'web_search']);
    expect(extractRequestedTools('openai', { tools: [{ type: 'function', name: 'lookup' }, { type: 'file_search' }, { type: 'code_interpreter' }, { type: 'image_generation' }], tool_choice: { type: 'function', name: 'lookup' } }))
      .toEqual(['function:lookup', 'file_search', 'code_execution', 'image_generation']);
    expect(extractRequestedTools('gemini', { tools: [{ functionDeclarations: [{ name: 'weather' }] }, { googleSearch: {} }, { urlContext: {} }, { codeExecution: {} }], toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: ['weather'] } } }))
      .toEqual(['function:weather', 'web_search', 'web_fetch', 'code_execution']);

    // Fail closed on remote MCP, computer use, unknown tools and dangling tool choices.
    expect(() => extractRequestedTools('claude', { tools: [{ type: 'mcp_toolset' }] })).toThrow(/does not allow Claude tool type/);
    expect(() => extractRequestedTools('openai', { tools: [{ type: 'mcp', server_url: 'https://evil.example' }] })).toThrow(/does not allow OpenAI tool type/);
    expect(() => extractRequestedTools('gemini', { tools: [{ retrieval: {} }] })).toThrow(/does not allow Gemini tool/);
    expect(() => extractRequestedTools('claude', { tool_choice: { type: 'auto' } })).toThrow(/tool_choice requires tools/);
    expect(() => extractRequestedTools('claude', { tools: [{ name: 'a' }], tool_choice: { type: 'tool', name: 'b' } })).toThrow(/declared function tool/);
    expect(() => extractRequestedTools('openai', { tools: [{ type: 'function', name: 'a' }], tool_choice: { type: 'web_search' } })).toThrow(/declared tool/);
    expect(() => extractRequestedTools('gemini', { tools: [{ functionDeclarations: [{ name: 'a' }] }], toolConfig: { retrievalConfig: {} } })).toThrow(/functionCallingConfig/);
  });

  it('allows client function tools for sessions/API keys and requires DBA-Allow-Server-Tools for server tools', async () => {
    const links = await liveLinks();
    const apiKey = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { name: 'broker', scopes: ['models:invoke'] } })).body.secret;
    const before = await balance();
    // Client function tool succeeds on an API key without extra headers.
    const fnCall = { ...CLAUDE_BASE, link: links.anthropic, tools: [{ name: 'calc', input_schema: { type: 'object' } }], tool_choice: { type: 'auto' } };
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${apiKey}`, body: fnCall })).status).toBe(200);
    expect(vendorCalls[0].body.tools).toEqual(fnCall.tools);
    // Server tool is refused free without explicit header opt-in.
    const webCall = { ...CLAUDE_BASE, link: links.anthropic, tools: [{ type: 'web_search_20250305', name: 'web_search' }] };
    const afterFn = await balance();
    expect(await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${apiKey}`, body: webCall }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['web_search'] } });
    expect(await balance()).toBe(afterFn);
    // With DBA-Allow-Server-Tools matching the requested server tool, it succeeds.
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${apiKey}`, headers: { 'DBA-Allow-Server-Tools': 'web_search' }, body: webCall })).status).toBe(200);
    // Unknown server tool in header is refused free.
    expect((await call(env, 'POST', '/api/v1/claude/messages', { auth: `ApiKey ${apiKey}`, headers: { 'DBA-Allow-Server-Tools': 'mcp' }, body: { ...CLAUDE_BASE, link: links.anthropic } })).body.code).toBe('invalid_request');
    expect(await balance()).toBe(before - 2 * price('broker_fee'));
  });

  it('denies all tools on device grants by default and enforces limits.tools across Claude, OpenAI and Gemini', async () => {
    const links = await liveLinks();
    // Device grant with NO limits.tools cannot pass even a client function tool (nor widen via header).
    const noTools = await newDevice();
    const noToolsCred = (await enroll(env, 'alice', noTools, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*'] }] })).approve.body.credential;
    const before = await balance();
    expect(await callAsDevice(noTools, noToolsCred, '/api/v1/claude/messages', { ...CLAUDE_BASE, link: links.anthropic, tools: [{ name: 'calc', input_schema: { type: 'object' } }] }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['function:calc'] } });
    expect(await callAsDevice(noTools, noToolsCred, '/api/v1/claude/messages', { ...CLAUDE_BASE, link: links.anthropic, tools: [{ type: 'web_search_20250305', name: 'web_search' }] }, { 'DBA-Allow-Server-Tools': 'web_search' }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['web_search'] } });
    expect(await balance()).toBe(before);

    // Device grant with exact function + named server tools works across all three model families.
    const scoped = await newDevice();
    const scopedCred = (await enroll(env, 'alice', scoped, {
      aud: ['devicebasedauth.org'],
      grants: [{ actions: ['dba:models:invoke'], resources: ['claude/*', 'openai/*', 'gemini/*'], limits: { tools: ['function:calc', 'web_search', 'code_execution'] } }]
    })).approve.body.credential;
    expect((await callAsDevice(scoped, scopedCred, '/api/v1/claude/messages', { ...CLAUDE_BASE, link: links.anthropic, tools: [{ name: 'calc', input_schema: { type: 'object' } }, { type: 'web_search_20250305', name: 'web_search' }] })).status).toBe(200);
    expect((await callAsDevice(scoped, scopedCred, '/api/v1/openai/responses', { ...OPENAI_BASE, tools: [{ type: 'function', name: 'calc' }, { type: 'code_interpreter' }] })).status).toBe(200);
    expect((await callAsDevice(scoped, scopedCred, '/api/v1/gemini/generate', { ...GEMINI_BASE, tools: [{ functionDeclarations: [{ name: 'calc' }] }, { googleSearch: {} }] })).status).toBe(200);

    // Unlisted function or server tool is refused free.
    expect(await callAsDevice(scoped, scopedCred, '/api/v1/claude/messages', { ...CLAUDE_BASE, link: links.anthropic, tools: [{ name: 'other', input_schema: { type: 'object' } }] }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['function:other'] } });
    expect(await callAsDevice(scoped, scopedCred, '/api/v1/openai/responses', { ...OPENAI_BASE, tools: [{ type: 'file_search' }] }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['file_search'] } });
    expect(await callAsDevice(scoped, scopedCred, '/api/v1/gemini/generate', { ...GEMINI_BASE, tools: [{ urlContext: {} }] }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted', tools: ['web_fetch'] } });

    // Wildcard "function" allows any client function tool, never server tools.
    const anyFn = await newDevice();
    const anyFnCred = (await enroll(env, 'alice', anyFn, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: ['openai/*'], limits: { tools: ['function'] } }] })).approve.body.credential;
    expect((await callAsDevice(anyFn, anyFnCred, '/api/v1/openai/responses', { ...OPENAI_BASE, tools: [{ type: 'function', name: 'anything' }] })).status).toBe(200);
    expect(await callAsDevice(anyFn, anyFnCred, '/api/v1/openai/responses', { ...OPENAI_BASE, tools: [{ type: 'web_search' }] }))
      .toMatchObject({ status: 403, body: { code: 'tools_not_granted' } });
  });

  it('keeps tools and monthly spend caps on one complete matching grant', async () => {
    const links = await liveLinks();
    const device = await newDevice();
    const cap = price('broker_fee') / 1e6;
    const cred = (await enroll(env, 'alice', device, {
      aud: ['devicebasedauth.org'],
      grants: [
        { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { tools: ['function:calc'] } },
        { actions: ['dba:models:invoke'], resources: ['claude/*'], limits: { tools: ['web_search'], spend_usd_per_month: cap } }
      ]
    })).approve.body.credential;
    const search = { ...CLAUDE_BASE, link: links.anthropic, tools: [{ type: 'web_search_20250305', name: 'web_search' }] };
    expect((await callAsDevice(device, cred, '/api/v1/claude/messages', search)).status).toBe(200);
    // Grant 1's unlimited spend cannot pay for Grant 2's web_search.
    expect(await callAsDevice(device, cred, '/api/v1/claude/messages', search)).toMatchObject({ status: 402, body: { code: 'credential_budget_reached' } });
    // Grant 1 still serves function:calc.
    expect((await callAsDevice(device, cred, '/api/v1/claude/messages', { ...CLAUDE_BASE, link: links.anthropic, tools: [{ name: 'calc', input_schema: { type: 'object' } }] })).status).toBe(200);
  });
});

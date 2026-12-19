import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { testEnv, call } from '../test-utils/env.js';
import { resetDocsCache } from './services/docs-mcp.js';

// The assets binding, serving the committed frontend/ files as Cloudflare would.
const assets = { fetch: async request => {
  const path = `frontend${new URL(request.url).pathname}`;
  return existsSync(path) ? new Response(readFileSync(path), { headers: { 'Content-Type': 'application/json' } }) : new Response('not found', { status: 404 });
} };
let env;
const rpc = (method, params) => call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 1, method, params } });
const tool = async (name, args) => JSON.parse((await rpc('tools/call', { name, arguments: args })).body.result.content[0].text);

describe('docs for agents (B18 DX10)', () => {
  beforeEach(async () => { env = await testEnv(); env.ASSETS = assets; resetDocsCache(); });

  it('docs_search finds an error code, an operation path and a concept, free', async () => {
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const code = await tool('docs_search', { query: 'insufficient_balance' });
    expect(code.results[0]).toMatchObject({ id: 'dba:error/insufficient_balance', kind: 'error' });
    expect(code.results[0].url).toMatch(/^https:\/\/devicebasedauth\.org\/docs\//);
    const path = await tool('docs_search', { query: 'GET /api/v1/whoami', kind: 'operation', limit: 3 });
    expect(path.results[0].id).toBe('dba:op/get_api_v1_whoami');
    expect(path.results.length).toBeLessThanOrEqual(3);
    expect((await tool('docs_search', { query: 'dpop proof', kind: 'concept' })).results[0].id).toBe('dba:concept/dpop-proof');
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('accepts the docs runner\'s origin and refuses others', async () => {
    const send = origin => call(env, 'POST', '/mcp', { auth: 'alice', headers: { Origin: origin }, body: { jsonrpc: '2.0', id: 1, method: 'ping' } });
    expect((await send('https://elsewhere.example')).status).toBe(403);
    expect((await send('http://127.0.0.1:8789')).status).toBe(403);
    env.DOCS_RUNNER_ORIGIN = 'http://127.0.0.1:8789';
    const allowed = await send('http://127.0.0.1:8789');
    expect(allowed.status).toBe(200);
    // Without this header the runner's browser hides the answer ("Failed to fetch").
    expect(allowed.headers.get('Access-Control-Allow-Origin')).toBe('*');
    expect((await send('https://elsewhere.example')).status).toBe(403);
  });

  it('refuses bad arguments as a tool error', async () => {
    const response = await rpc('tools/call', { name: 'docs_search', arguments: { query: '' } });
    expect(response.body.result.isError).toBe(true);
  });

  it('lists each example as a prompt and returns its steps and how to run it', async () => {
    const init = await rpc('initialize', {});
    expect(init.body.result.capabilities.prompts).toEqual({});
    const prompts = (await rpc('prompts/list')).body.result.prompts;
    expect(prompts.map(p => p.name)).toEqual(expect.arrayContaining(['example_whoami', 'example_quote_and_token']));
    const got = (await rpc('prompts/get', { name: 'example_quote_and_token' })).body.result;
    const text = got.messages[0].content.text;
    expect(text).toContain('https://devicebasedauth.org/docs/examples/quote-and-token.html');
    expect(text).toContain('dba:op/post_api_v1_token');
    expect(text).toContain('GET {{sites.dba}}/api/v1/quote?op=token');
    expect(text).toContain('at most 100 µ$');
    // The prompt offers Run exactly when the example pages do.
    const { runner } = JSON.parse(readFileSync('frontend/docs/kit-config.json', 'utf8'));
    expect(/press Run on production/.test(text)).toBe(Boolean(runner?.enabled));
    expect(/not live yet/.test(text)).toBe(!runner?.enabled);
    expect((await rpc('prompts/get', { name: 'example_nope' })).body.error.code).toBe(-32602);
  });
});

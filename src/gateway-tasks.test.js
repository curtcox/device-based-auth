import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, meter, settle, runAlarms, ORIGIN } from '../test-utils/env.js';
import { sha256b64u, decodeJws } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { MAX_MCP_TASKS_PER_CONNECTOR, RELATED_TASK_META, MIN_TASK_TTL_MS, MAX_TASK_TTL_MS, DEFAULT_TASK_TTL_MS } from './services/mcp-tasks.js';

// STATUS B17 VX8: MCP Tasks (2025-11-25) for long calls on the gateway connector (/mcp/all).

const CLIENT = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const OTHER_CLIENT = 'https://chatgpt.com/oauth/mcp-client-metadata.json';
const OTHER_CALLBACK = 'https://chatgpt.com/connector_platform_oauth_redirect';
const GATEWAY = `${ORIGIN}/mcp/all`;
const verifier = 'v'.repeat(50);

let env; let siteCalls; let siteAnswer;

beforeEach(async () => {
  clearCimdCache();
  env = await testEnv();
  env.CIMD_FETCH = async url => {
    if (String(url) === CLIENT) return Response.json({ client_id: CLIENT, redirect_uris: [CALLBACK] });
    if (String(url) === OTHER_CLIENT) return Response.json({ client_id: OTHER_CLIENT, redirect_uris: [OTHER_CALLBACK] });
    return new Response('nope', { status: 404 });
  };
  siteCalls = [];
  siteAnswer = async body => Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `${body.params.name} ok` }], isError: false } });
  env.GATEWAY_FETCH = async (url, init) => {
    const body = JSON.parse(init.body);
    siteCalls.push({ url, auth: init.headers.Authorization, body, signal: init.signal });
    return siteAnswer(body, init);
  };
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});

const form = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));

async function connect(scope, owner = 'alice', clientId = CLIENT, callback = CALLBACK) {
  const approved = await call(env, 'POST', '/oauth/authorize', {
    auth: owner,
    body: { client_id: clientId, redirect_uri: callback, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: GATEWAY, approve: true, ...(scope ? { scope } : {}) }
  });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const tokens = await form({ grant_type: 'authorization_code', code, client_id: clientId, redirect_uri: callback, code_verifier: verifier, resource: GATEWAY });
  expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
  return tokens.body;
}

let nextId = 1;
async function rpc(token, method, params) {
  const response = await worker.fetch(new Request(GATEWAY, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, ...(params !== undefined ? { params } : {}) })
  }), env);
  return { status: response.status, headers: response.headers, body: await response.json() };
}

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

describe('gateway MCP tasks (VX8)', () => {
  it('advertises task capabilities and execution.taskSupport on tools that call sites', async () => {
    const tokens = await connect();
    const init = await rpc(tokens.access_token, 'initialize');
    expect(init.body.result.capabilities.tasks).toEqual({ list: {}, cancel: {}, requests: { tools: { call: {} } } });

    const tools = (await rpc(tokens.access_token, 'tools/list')).body.result.tools;
    expect(tools.find(t => t.name === 'explain_setup').execution).toBeUndefined();
    expect(tools.find(t => t.name === 'joined_balances').execution).toEqual({ taskSupport: 'optional' });
    expect(tools.find(t => t.name === 'quote_plan').execution).toEqual({ taskSupport: 'optional' });
    expect(tools.find(t => t.name === 'hashbin_balance').execution).toEqual({ taskSupport: 'optional' });
  });

  it('runs a site tool as a task: returns CreateTaskResult immediately, completes in background, and delivers result with related-task meta', async () => {
    const tokens = await connect('hashbin:content:write');
    const gate = deferred();
    siteAnswer = async body => {
      await gate.promise;
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '{"published":"abc"}' }], structuredContent: { published: 'abc' }, isError: false } });
    };

    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const m = meter(env);
    const created = await rpc(tokens.access_token, 'tools/call', { name: 'hashbin_publish', arguments: { content: 'hi' }, task: { ttl: 60_000 } });
    expect(created.status).toBe(200);
    const task = created.body.result.task;
    expect(task).toMatchObject({ status: 'working', ttl: 60_000, pollInterval: 1000 });
    expect(task.taskId).toMatch(/^mtask_/);

    // Polling while in flight reports working.
    const working = await rpc(tokens.access_token, 'tasks/get', { taskId: task.taskId });
    expect(working.body.result).toMatchObject({ taskId: task.taskId, status: 'working' });

    // Complete the upstream site call and wait for the DO background work.
    gate.resolve();
    await settle(env);

    const done = await rpc(tokens.access_token, 'tasks/get', { taskId: task.taskId });
    expect(done.body.result).toMatchObject({ taskId: task.taskId, status: 'completed' });
    expect(done.body.result.statusMessage).toBeUndefined();

    const result = await rpc(tokens.access_token, 'tasks/result', { taskId: task.taskId });
    expect(result.body.result).toEqual({
      content: [{ type: 'text', text: '{"published":"abc"}' }],
      structuredContent: { published: 'abc' },
      isError: false,
      _meta: { [RELATED_TASK_META]: { taskId: task.taskId } }
    });

    const after = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect(after).toBe(before - price('gateway_call') - 3 * price('read'));
    // Create + finish + 3 reads fits their summed worst cases.
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.gateway_call.rowWrites + 3 * OPERATIONS.read.rowWrites);
  });

  it('tasks/result awaits an in-flight call and returns as soon as it finishes', async () => {
    const tokens = await connect('cronly:run');
    const gate = deferred();
    siteAnswer = async body => {
      await gate.promise;
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'slow ok' }], isError: false } });
    };

    const { taskId } = (await rpc(tokens.access_token, 'tools/call', { name: 'cronly_run_job', arguments: { job: 'j1' }, task: {} })).body.result.task;
    const pendingResult = rpc(tokens.access_token, 'tasks/result', { taskId });
    await new Promise(r => setTimeout(r, 10));
    gate.resolve();
    const result = await pendingResult;
    expect(result.body.result.content[0].text).toBe('slow ok');
    expect(result.body.result._meta[RELATED_TASK_META]).toEqual({ taskId });
  });

  it('marks a tool error (isError: true) as failed while still returning the tool error from tasks/result', async () => {
    const tokens = await connect();
    siteAnswer = async body => Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ error: 'quota exceeded' }) }], isError: true } });

    const { taskId } = (await rpc(tokens.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} })).body.result.task;
    await settle(env);

    const status = (await rpc(tokens.access_token, 'tasks/get', { taskId })).body.result;
    expect(status).toMatchObject({ taskId, status: 'failed', statusMessage: 'quota exceeded' });

    const res = (await rpc(tokens.access_token, 'tasks/result', { taskId })).body.result;
    expect(res.isError).toBe(true);
    expect(res._meta[RELATED_TASK_META]).toEqual({ taskId });
  });

  it('cancels an in-flight task for free, aborts the upstream fetch, and refuses cancelling terminal tasks', async () => {
    const tokens = await connect();
    const gate = deferred();
    let aborted = false;
    siteAnswer = async (body, init) => {
      init.signal.addEventListener('abort', () => { aborted = true; });
      await gate.promise;
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: 'late' }], isError: false } });
    };

    const { taskId } = (await rpc(tokens.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} })).body.result.task;
    const beforeCancel = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const cancelled = await rpc(tokens.access_token, 'tasks/cancel', { taskId });
    expect(cancelled.body.result).toMatchObject({ taskId, status: 'cancelled' });
    expect(aborted).toBe(true);
    // Cancel is free (prepaid by task creation).
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(beforeCancel);

    // Even if the upstream promise resolves late, the cancelled status stays terminal.
    gate.resolve();
    await settle(env);
    expect((await rpc(tokens.access_token, 'tasks/get', { taskId })).body.result.status).toBe('cancelled');
    // tasks/result on a cancelled task returns a JSON-RPC error.
    expect((await rpc(tokens.access_token, 'tasks/result', { taskId })).body.error).toMatchObject({ code: -32602, data: { code: 'task_cancelled' } });
    // Cancelling a terminal task is refused with -32602.
    expect((await rpc(tokens.access_token, 'tasks/cancel', { taskId })).body.error).toMatchObject({ code: -32602, data: { code: 'task_terminal' } });
  });

  it('supports task-augmented joined_balances and quote_plan, and refuses task mode on explain_setup', async () => {
    const tokens = await connect('hashbin:balance:read hashbin:content:write');
    siteAnswer = async body => {
      if (body.params._meta?.['org.devicebasedauth/dry_run']) {
        return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '{}' }], structuredContent: { dry_run: true, operation: 'publish', price_microdollars: 50, balance_microdollars: 500 }, isError: false } });
      }
      return Response.json({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: '{"balance_microdollars":500}' }], isError: false } });
    };

    const refused = await rpc(tokens.access_token, 'tools/call', { name: 'explain_setup', arguments: {}, task: {} });
    expect(refused.body.error).toMatchObject({ code: -32601, data: { code: 'task_not_supported' } });

    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const balTask = (await rpc(tokens.access_token, 'tools/call', { name: 'joined_balances', arguments: {}, task: {} })).body.result.task;
    await settle(env);
    const balResult = (await rpc(tokens.access_token, 'tasks/result', { taskId: balTask.taskId })).body.result;
    expect(balResult.structuredContent.sites).toEqual([{ site: 'hashbin.org', balance: { balance_microdollars: 500 } }]);
    expect(balResult._meta[RELATED_TASK_META]).toEqual({ taskId: balTask.taskId });

    const quoteTask = (await rpc(tokens.access_token, 'tools/call', { name: 'quote_plan', arguments: { steps: [{ tool: 'hashbin_publish', arguments: { content: 'hi' } }] }, task: {} })).body.result.task;
    await settle(env);
    const quoteResult = (await rpc(tokens.access_token, 'tasks/result', { taskId: quoteTask.taskId })).body.result;
    expect(quoteResult.structuredContent.complete).toBe(true);
    expect(quoteResult.structuredContent.sites[0].price_microdollars).toBe(50);

    const after = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    // Each composite task charged read + 1 gateway_call, plus 2 tasks/result reads.
    expect(after).toBe(before - 2 * (price('read') + price('gateway_call')) - 2 * price('read'));
  });

  it('isolates tasks per connector, clamps TTL, enforces active-task cap, and cleans up on revoke and expiry', async () => {
    const claude = await connect();
    const chatgpt = await connect(undefined, 'alice', OTHER_CLIENT, OTHER_CALLBACK);

    const lowTtl = (await rpc(claude.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: { ttl: 1 } })).body.result.task;
    expect(lowTtl.ttl).toBe(MIN_TASK_TTL_MS);
    const highTtl = (await rpc(claude.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: { ttl: 99_999_999 } })).body.result.task;
    expect(highTtl.ttl).toBe(MAX_TASK_TTL_MS);
    const defaultTtl = (await rpc(claude.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} })).body.result.task;
    expect(defaultTtl.ttl).toBe(DEFAULT_TASK_TTL_MS);
    await settle(env);

    // Claude lists its 3 tasks; ChatGPT sees none and cannot read Claude's task.
    expect((await rpc(claude.access_token, 'tasks/list')).body.result.tasks).toHaveLength(3);
    expect((await rpc(chatgpt.access_token, 'tasks/list')).body.result.tasks).toHaveLength(0);
    expect((await rpc(chatgpt.access_token, 'tasks/get', { taskId: lowTtl.taskId })).body.error.code).toBe(-32602);

    // Fill up to MAX_MCP_TASKS_PER_CONNECTOR, then one more is refused (409 -> -32602).
    for (let i = 3; i < MAX_MCP_TASKS_PER_CONNECTOR; i++) {
      expect((await rpc(claude.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: { ttl: MIN_TASK_TTL_MS } })).body.result.task.taskId).toMatch(/^mtask_/);
    }
    await settle(env);
    const overflow = await rpc(claude.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} });
    expect(overflow.body.error).toMatchObject({ code: -32602, data: { code: 'too_many_tasks' } });

    // Revoking the connector drops its tasks.
    const cid = decodeJws(claude.access_token).payload.cid;
    expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' })).status).toBe(200);
    const accountDo = env.ACCOUNTS.objects.get('alice');
    expect((await accountDo.storage.list({ prefix: 'mcptask:' })).size).toBe(0);

    // Alarm prunes expired tasks.
    const cgTask = (await rpc(chatgpt.access_token, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: { ttl: MIN_TASK_TTL_MS } })).body.result.task;
    await settle(env);
    expect((await accountDo.storage.list({ prefix: 'mcptask:' })).size).toBe(1);
    const stored = await accountDo.storage.get(`mcptask:${cgTask.taskId}`);
    await accountDo.storage.put(`mcptask:${cgTask.taskId}`, { ...stored, expires_at: Date.now() - 1 });
    await runAlarms(env);
    expect((await accountDo.storage.list({ prefix: 'mcptask:' })).size).toBe(0);
  });

  it('challenges for step-up scope on OAuth clients and enforces agent-key caps without charging on refusal', async () => {
    const narrow = await connect('cronly:read');
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    const stepUp = await rpc(narrow.access_token, 'tools/call', { name: 'cronly_run_job', arguments: { job: 'j1' }, task: {} });
    expect(stepUp.status).toBe(403);
    expect(stepUp.headers.get('WWW-Authenticate')).toContain('scope="cronly:read cronly:run"');
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);

    // Agent key with a cap covering only 1 gateway_call.
    const keyRes = await call(env, 'POST', '/api/v1/agent-keys', { auth: 'alice', body: { name: 'worker', actions: ['hashbin:balance:read'], monthly_cap_microdollars: price('gateway_call') } });
    const key = keyRes.body.key;
    const ok = await rpc(key, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} });
    expect(ok.body.result.task.taskId).toMatch(/^mtask_/);
    await settle(env);
    const capped = await rpc(key, 'tools/call', { name: 'hashbin_balance', arguments: {}, task: {} });
    expect(capped.body.error).toMatchObject({ code: -32002, data: { code: 'agent_key_cap_reached' } });
  });
});

import { describe, it, expect, beforeEach } from 'vitest';
import { UsageError } from './errors.js';
import { createClient } from './client.js';
import { enrollmentPayload, signEnrollmentRequest, pollEnrollment } from './enrollment.js';
import { newDeviceKey } from './device-key.js';
import { mcpEndpoint, parseSseJson, createMcpBridge } from './mcp.js';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';

describe('mcpEndpoint', () => {
  it('resolves built-in aliases and validates explicit URLs', () => {
    expect(mcpEndpoint('http://localhost:8787', 'dba')).toBe('http://localhost:8787/mcp');
    expect(mcpEndpoint(ORIGIN)).toBe(`${ORIGIN}/mcp`);
    expect(mcpEndpoint(ORIGIN, 'hashbin')).toBe('https://hashbin.org/mcp');
    expect(mcpEndpoint(ORIGIN, 'cronly.org')).toBe('https://cronly.org/mcp');
    expect(mcpEndpoint(ORIGIN, 'subetha')).toBe('https://subetha.us/mcp');
    expect(mcpEndpoint(ORIGIN, 'https://mcp.subetha.us/mcp')).toBe('https://mcp.subetha.us/mcp');
    expect(mcpEndpoint(ORIGIN, 'http://127.0.0.1:8790/mcp')).toBe('http://127.0.0.1:8790/mcp');
    expect(() => mcpEndpoint(ORIGIN, 'http://example.com/mcp')).toThrow(UsageError);
    expect(() => mcpEndpoint(ORIGIN, 'https://user:pass@hashbin.org/mcp')).toThrow(UsageError);
    expect(() => mcpEndpoint(ORIGIN, 'not-a-site')).toThrow(UsageError);
    expect(() => mcpEndpoint(ORIGIN, '   ')).toThrow(UsageError);
  });
});

describe('parseSseJson', () => {
  it('extracts JSON-RPC frames from SSE streams and skips keepalives', () => {
    const stream = ': keepalive\n\nevent: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\ndata: [DONE]\n\n';
    expect(parseSseJson(stream)).toEqual([{ jsonrpc: '2.0', id: 1, result: { ok: true } }]);
  });
});

describe('createMcpBridge against the real Worker /mcp', () => {
  let env; let client;
  beforeEach(async () => {
    env = await testEnv();
    client = createClient({ origin: ORIGIN, fetch: (url, init) => worker.fetch(new Request(url, init), env) });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  });

  async function enroll(grants = [{ actions: ['dba:account:read'] }]) {
    const key = await newDeviceKey();
    const req = await signEnrollmentRequest(key, enrollmentPayload({ aud: ['devicebasedauth.org'], grants, name: 'Desktop MCP' }));
    const start = await client.request('POST', '/api/v1/enrollments', { body: { request: req } });
    await call(env, 'POST', '/api/v1/enrollments/approve', { auth: 'alice', body: { request: start.request } });
    const done = await pollEnrollment(client, start, { sleep: async () => {} });
    return { key, credential: done.credential };
  }

  it('signs initialize, notifications, tools/list and tools/call with DPoP and handles nonce challenges', async () => {
    const device = await enroll();
    const seen = [];
    const bridge = createMcpBridge({
      url: mcpEndpoint(ORIGIN, 'dba'),
      getDevice: async () => device,
      fetch: async (url, init) => {
        const res = await worker.fetch(new Request(url, init), env);
        seen.push(`${res.status}`);
        return res;
      }
    });

    // Restart the account DO to trigger a real 401 use_dpop_nonce challenge on the first MCP call.
    env.ACCOUNTS.restart('alice');
    const [initReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'desktop', version: '1.0' } } }));
    expect(initReply).toMatchObject({ jsonrpc: '2.0', id: 1, result: { serverInfo: { name: 'devicebasedauth' } } });
    expect(seen).toEqual(['401', '200']);

    // Notification produces no stdout reply.
    expect(await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }))).toEqual([]);

    // Subsequent requests reuse the nonce without a 401 round trip.
    const [listReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }));
    expect(listReply.result.tools.map(t => t.name)).toContain('whoami');

    const [whoReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'whoami', arguments: {} } }));
    const who = JSON.parse(whoReply.result.content[0].text);
    expect(who).toMatchObject({ account: 'alice', kind: 'device' });

    const [balReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'balance', arguments: {} } }));
    expect(balReply.result.isError).toBe(false);
    expect(JSON.parse(balReply.result.content[0].text).balance_microdollars).toBeGreaterThan(0);

    // Revoking the device immediately produces a JSON-RPC error instead of crashing stdout.
    await client.request('POST', '/api/v1/self/revoke', { device, body: {} });
    const [revokedReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 5, method: 'tools/list' }));
    expect(revokedReply).toMatchObject({ jsonrpc: '2.0', id: 5, error: { code: -32000, data: { status: 401, code: 'revoked' } } });
  });

  it('handles blank lines, invalid JSON, SSE streams, and attaches DBA-Confirmation when present', async () => {
    const device = await enroll();
    let seenHeaders;
    const bridge = createMcpBridge({
      url: 'https://hashbin.org/mcp',
      getDevice: async () => device,
      getConfirmation: async () => 'confirm.jwt.value',
      fetch: async (_url, init) => {
        seenHeaders = init.headers;
        return new Response('data: {"jsonrpc":"2.0","id":7,"result":{"tools":[]}}\n\n', { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
    });

    expect(await bridge.handleLine('   ')).toEqual([]);
    expect((await bridge.handleLine('{bad json'))[0].error.code).toBe(-32700);
    expect((await bridge.handleLine('{"jsonrpc":"1.0","id":1}'))[0].error.code).toBe(-32600);

    const [sseReply] = await bridge.handleLine(JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' }));
    expect(sseReply).toEqual({ jsonrpc: '2.0', id: 7, result: { tools: [] } });
    expect(seenHeaders.Authorization).toMatch(/^DBA /);
    expect(seenHeaders.DPoP).toBeTruthy();
    expect(seenHeaders['DBA-Confirmation']).toBe('confirm.jwt.value');
  });
});

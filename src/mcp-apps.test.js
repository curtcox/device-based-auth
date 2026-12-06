import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { APPROVAL_STATUS_URI, BALANCE_CARD_URI, CRONLY_TIMELINE_URI, HASHBIN_PREVIEW_URI, MCP_APP_DOMAIN, MCP_APP_MIME, QUOTE_CARD_URI } from './services/mcp-apps.js';
import { validateToolCatalog, TOOL_CATALOG_FORMAT } from './services/tool-catalog.js';

// STATUS B17 VX8, B13 AN4 §7.3, B14 OA2 §7.1 / OA3 §7.2: MCP Apps UI resources and _meta["mcp/www_authenticate"].

const CLIENT = 'https://claude.ai/oauth/mcp-oauth-client-metadata';
const CALLBACK = 'https://claude.ai/api/mcp/auth_callback';
const GATEWAY = `${ORIGIN}/mcp/all`;
const verifier = 'v'.repeat(50);

let env;

beforeEach(async () => {
  clearCimdCache();
  env = await testEnv();
  env.CIMD_FETCH = async url => String(url) === CLIENT ? Response.json({ client_id: CLIENT, redirect_uris: [CALLBACK] }) : new Response('nope', { status: 404 });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function connectGateway(scope) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CLIENT, redirect_uri: CALLBACK, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource: GATEWAY, approve: true, ...(scope ? { scope } : {}) } });
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const r = await worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: CLIENT, redirect_uri: CALLBACK, code_verifier: verifier, resource: GATEWAY }) }), env);
  return (await r.json()).access_token;
}

async function gwRpc(token, method, params) {
  const r = await worker.fetch(new Request(GATEWAY, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) }) }), env);
  return { status: r.status, headers: r.headers, body: await r.json() };
}

describe('MCP Apps UI resources on /mcp (VX8, AN4 §7.3, OA3 §7.2)', () => {
  it('advertises resources, lists and serves read-only sandboxed HTML widgets without innerHTML or approval controls', async () => {
    const init = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 1, method: 'initialize' } });
    expect(init.body.result.capabilities.resources).toEqual({});

    const listed = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 2, method: 'resources/list' } });
    const resources = listed.body.result.resources;
    expect(resources.map(r => r.uri)).toEqual([BALANCE_CARD_URI, QUOTE_CARD_URI, APPROVAL_STATUS_URI]);
    for (const r of resources) {
      expect(r.mimeType).toBe(MCP_APP_MIME);
      expect(r._meta.ui).toEqual({ domain: MCP_APP_DOMAIN, csp: { connectDomains: [], resourceDomains: [], frameDomains: [] } });

      const read = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 3, method: 'resources/read', params: { uri: r.uri } } });
      const content = read.body.result.contents[0];
      expect(content.uri).toBe(r.uri);
      expect(content.mimeType).toBe(MCP_APP_MIME);
      expect(content._meta.ui.domain).toBe(MCP_APP_DOMAIN);
      expect(content.text).toContain('<!doctype html>');
      expect(content.text).toContain('ui/notifications/tool-result');
      // VX13 invariants: no innerHTML, no forms/buttons for approvals, no network calls
      expect(content.text).not.toMatch(/innerHTML|<form|<button|\bfetch\s*\(/i);
    }

    const missing = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 4, method: 'resources/read', params: { uri: 'ui://devicebasedauth.org/unknown' } } });
    expect(missing.body.error.code).toBe(-32002);
  });

  it('attaches _meta.ui.resourceUri and invoking/invoked strings on DBA tools', async () => {
    const listed = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    const byName = Object.fromEntries(listed.body.result.tools.map(t => [t.name, t]));
    expect(byName.balance._meta).toEqual({ ui: { resourceUri: BALANCE_CARD_URI }, 'openai/outputTemplate': BALANCE_CARD_URI });
    expect(byName.joined_balances._meta).toMatchObject({
      ui: { resourceUri: BALANCE_CARD_URI },
      'openai/outputTemplate': BALANCE_CARD_URI,
      'openai/toolInvocation/invoking': expect.any(String),
      'openai/toolInvocation/invoked': expect.any(String)
    });
    expect(byName.quote._meta.ui.resourceUri).toBe(QUOTE_CARD_URI);
    expect(byName.request_enrollment._meta.ui.resourceUri).toBe(APPROVAL_STATUS_URI);
    expect(byName.whoami._meta).toBeUndefined();
  });
});

describe('MCP Apps and _meta["mcp/www_authenticate"] on /mcp/all (VX8, OA2 §7.1)', () => {
  it('serves gateway UI resources, links composite tools, and exposes mcp/www_authenticate on step-up and site 403', async () => {
    const token = await connectGateway('cronly:read');
    const init = await gwRpc(token, 'initialize');
    expect(init.body.result.capabilities.resources).toEqual({ listChanged: false });

    const resList = await gwRpc(token, 'resources/list');
    expect(resList.body.result.resources.map(r => r.uri)).toEqual([
      BALANCE_CARD_URI, QUOTE_CARD_URI, CRONLY_TIMELINE_URI, HASHBIN_PREVIEW_URI
    ]);
    const card = await gwRpc(token, 'resources/read', { uri: QUOTE_CARD_URI });
    expect(card.body.result.contents[0].mimeType).toBe(MCP_APP_MIME);
    const cronlyCard = await gwRpc(token, 'resources/read', { uri: CRONLY_TIMELINE_URI });
    expect(cronlyCard.body.result.contents[0].text).not.toContain('innerHTML');
    expect(cronlyCard.body.result.contents[0]._meta.ui.csp.connectDomains).toEqual([]);
    const hashbinCard = await gwRpc(token, 'resources/read', { uri: HASHBIN_PREVIEW_URI });
    expect(hashbinCard.body.result.contents[0].text).not.toContain('innerHTML');
    expect(hashbinCard.body.result.contents[0]._meta.ui.csp.connectDomains).toEqual([]);
    // DBA-only approval-status is not served by the gateway
    expect((await gwRpc(token, 'resources/read', { uri: APPROVAL_STATUS_URI })).body.error.code).toBe(-32002);

    const tools = (await gwRpc(token, 'tools/list')).body.result.tools;
    const byName = Object.fromEntries(tools.map(t => [t.name, t]));
    expect(byName.joined_balances._meta.ui.resourceUri).toBe(BALANCE_CARD_URI);
    expect(byName.quote_plan._meta.ui.resourceUri).toBe(QUOTE_CARD_URI);
    expect(byName.cronly_list_jobs._meta.ui.resourceUri).toBe(CRONLY_TIMELINE_URI);
    expect(byName.cronly_recent_runs._meta.ui.resourceUri).toBe(CRONLY_TIMELINE_URI);
    expect(byName.quote_plan._meta['openai/toolInvocation/invoking'].length).toBeLessThanOrEqual(64);

    // Step-up 403 carries both WWW-Authenticate header and _meta["mcp/www_authenticate"]
    const stepUp = await gwRpc(token, 'tools/call', { name: 'cronly_run_job', arguments: { job: 'j1' } });
    expect(stepUp.status).toBe(403);
    const hdr = stepUp.headers.get('WWW-Authenticate');
    expect(stepUp.body._meta['mcp/www_authenticate']).toEqual([hdr]);

    // If a sibling site returns 403 with WWW-Authenticate, the gateway forwards _meta["mcp/www_authenticate"] on the tool error
    const siteChallenge = 'Bearer error="insufficient_scope", scope="cronly:read cronly:admin"';
    env.GATEWAY_FETCH = async () => new Response('nope', { status: 403, headers: { 'WWW-Authenticate': siteChallenge } });
    const siteErr = await gwRpc(token, 'tools/call', { name: 'cronly_list_jobs', arguments: {} });
    expect(siteErr.status).toBe(200);
    expect(siteErr.body.result.isError).toBe(true);
    expect(siteErr.body.result._meta['mcp/www_authenticate']).toEqual([siteChallenge]);
  });
});

describe('tool catalog validation for ui_resource and invoking/invoked', () => {
  const baseTool = {
    name: 'a_b', title: 'A', description: 'Does a useful thing.', inputSchema: { type: 'object' },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    securitySchemes: [{ type: 'oauth2' }], third_party_content: []
  };
  const base = { format: TOOL_CATALOG_FORMAT, site: 'x.org', mcp_url: 'https://x.org/mcp' };

  it('accepts valid ui_resource and invoking/invoked, and rejects invalid ones', () => {
    expect(validateToolCatalog({ ...base, tools: [{ ...baseTool, ui_resource: 'ui://x.org/card', invoking: 'Working…', invoked: 'Done' }] })).toEqual([]);
    expect(validateToolCatalog({ ...base, tools: [{ ...baseTool, ui_resource: 'https://x.org/card' }] }).join()).toMatch(/ui_resource/);
    expect(validateToolCatalog({ ...base, tools: [{ ...baseTool, invoking: 'x'.repeat(65) }] }).join()).toMatch(/invoking/);
    expect(validateToolCatalog({ ...base, tools: [{ ...baseTool, invoked: '' }] }).join()).toMatch(/invoked/);
  });
});

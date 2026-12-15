import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../../test-utils/env.js';
import { checkVaultId, mcpTarget, pkcePair, newState, registrationBody, authorizeUrl, callbackCode, tokenRequest, vaultCredential, redactedCredential, checkOpenaiVaultId, openaiVaultCredential, agentsApiMcpTool } from './lib.js';
import { storeRequest } from './commands/openai-vault.js';
import { gatewayPolicy } from '../../src/services/gateway.js';

// `dba claude vault add` (task B17 VX9, AN5 §8.1): DBA's OAuth on this machine, then the tokens
// as a Managed Agents mcp_oauth vault credential that Anthropic refreshes.

const VAULT = 'vlt_011CZkZDLs7fYzm1hXNPeRjv';

describe('vault helpers', () => {
  it('check their inputs', () => {
    expect(checkVaultId(VAULT)).toBe(VAULT);
    expect(() => checkVaultId('vault')).toThrow(/vlt_/);
    expect(mcpTarget('https://devicebasedauth.org/x')).toBe('https://devicebasedauth.org/mcp/all');
    expect(mcpTarget(ORIGIN, 'https://hashbin.org/mcp#x')).toBe('https://hashbin.org/mcp');
    expect(() => mcpTarget(ORIGIN, 'http://hashbin.org/mcp')).toThrow(/https/);
    expect(() => mcpTarget(ORIGIN, 'hashbin')).toThrow(/gateway/);
  });

  it('take the code only with the right state and issuer', () => {
    const cb = 'http://127.0.0.1:5/callback?code=c1&state=s1&iss=https%3A%2F%2Fdevicebasedauth.org';
    expect(callbackCode(cb, 's1', 'https://devicebasedauth.org')).toBe('c1');
    expect(() => callbackCode(cb, 's2', 'https://devicebasedauth.org')).toThrow(/state/);
    expect(() => callbackCode(cb, 's1', 'https://evil.example')).toThrow(/evil/);
    expect(() => callbackCode('http://127.0.0.1:5/callback?error=access_denied&state=s1', 's1')).toThrow(/access_denied/);
  });

  it('refuse to build a credential that could not be refreshed, and mask tokens for printing', () => {
    expect(() => vaultCredential({ resource: `${ORIGIN}/mcp/all`, tokens: { access_token: 'a' }, clientId: 'c', tokenEndpoint: 't', vault: VAULT })).toThrow(/refresh token/);
    const c = vaultCredential({ resource: `${ORIGIN}/mcp/all`, tokens: { access_token: 'abcdefghij', refresh_token: 'dbar_secret', expires_in: 60 }, clientId: 'c', tokenEndpoint: 't', vault: VAULT, now: 0 });
    expect(c.auth.expires_at).toBe('1970-01-01T00:01:00.000Z');
    const masked = JSON.stringify(redactedCredential(c));
    expect(masked).not.toContain('abcdefghij');
    expect(masked).not.toContain('dbar_secret');
  });
});

describe('connecting a vault (against the Worker)', () => {
  let env;
  beforeEach(async () => {
    env = await testEnv();
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  });
  const post = (path, body, type = 'application/json') => worker.fetch(new Request(`${ORIGIN}${path}`, { method: 'POST', headers: { 'Content-Type': type }, body }), env).then(async r => ({ status: r.status, body: await r.json() }));

  it('registers a client of its own, redeems the code and gives Anthropic what it needs to refresh', async () => {
    const server = (await call(env, 'GET', '/.well-known/oauth-authorization-server')).body;
    const redirectUri = 'http://127.0.0.1:49152/callback';
    const resource = mcpTarget(ORIGIN);
    const client = await post('/oauth/register', JSON.stringify(registrationBody(VAULT, redirectUri)));
    expect(client.status).toBe(201);
    expect(client.body).toMatchObject({ client_name: `Managed Agents vault ${VAULT}`, token_endpoint_auth_method: 'none' });
    const { verifier, challenge } = await pkcePair();
    const state = newState();
    const url = new URL(authorizeUrl(server.authorization_endpoint, { clientId: client.body.client_id, redirectUri, challenge, state, resource, scope: 'hashbin:balance:read cronly:read' }));
    expect(url.origin + url.pathname).toBe(`${ORIGIN}/oauth/authorize`);
    // The owner approves in the browser (the consent page posts these fields).
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { ...Object.fromEntries(url.searchParams), approve: true } });
    expect(approved.status, JSON.stringify(approved.body)).toBe(200);
    const code = callbackCode(approved.body.redirect.replace(/^http:\/\/127\.0\.0\.1:\d+/, 'http://127.0.0.1:49152'), state, server.issuer);
    const tokens = await post('/oauth/token', tokenRequest({ code, clientId: client.body.client_id, redirectUri, verifier, resource }), 'application/x-www-form-urlencoded');
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);

    const credential = vaultCredential({ resource, tokens: tokens.body, clientId: client.body.client_id, tokenEndpoint: server.token_endpoint, vault: VAULT });
    expect(credential.auth).toMatchObject({ type: 'mcp_oauth', mcp_server_url: `${ORIGIN}/mcp/all`, refresh: { client_id: client.body.client_id, token_endpoint: `${ORIGIN}/oauth/token`, token_endpoint_auth: { type: 'none' }, resource } });
    expect(credential.auth.refresh.scope.split(' ').sort()).toEqual(['cronly:read', 'hashbin:balance:read']);

    // Anthropic's refresh: the refresh_token grant with the stored client, resource and scope.
    const r = credential.auth.refresh;
    const refreshed = await post('/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r.refresh_token, client_id: r.client_id, resource: r.resource, scope: r.scope }), 'application/x-www-form-urlencoded');
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(refreshed.body.refresh_token).not.toBe(r.refresh_token);
    // The connection is this vault's own connector record, revocable alone.
    const listed = (await call(env, 'GET', '/api/v1/credentials', { auth: 'alice' })).body.items.filter(c => c.device?.kind === 'connector');
    expect(listed.map(c => c.device.name)).toEqual([`Managed Agents vault ${VAULT} (connector)`]);
  });

  it('gives the OpenAI Agents API an mcp_oauth credential it can refresh without a resource (B14 OA5)', async () => {
    const OVAULT = 'vault_abc123';
    const server = (await call(env, 'GET', '/.well-known/oauth-authorization-server')).body;
    const redirectUri = 'http://127.0.0.1:49153/callback';
    const resource = mcpTarget(ORIGIN);
    const client = await post('/oauth/register', JSON.stringify(registrationBody(OVAULT, redirectUri, `Agents API vault ${OVAULT}`)));
    expect(client.body.client_name).toBe(`Agents API vault ${OVAULT}`);
    const { verifier, challenge } = await pkcePair();
    const state = newState();
    const url = new URL(authorizeUrl(server.authorization_endpoint, { clientId: client.body.client_id, redirectUri, challenge, state, resource, scope: 'cronly:read' }));
    const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { ...Object.fromEntries(url.searchParams), approve: true } });
    const code = callbackCode(approved.body.redirect.replace(/^http:\/\/127\.0\.0\.1:\d+/, 'http://127.0.0.1:49153'), state, server.issuer);
    const tokens = await post('/oauth/token', tokenRequest({ code, clientId: client.body.client_id, redirectUri, verifier, resource }), 'application/x-www-form-urlencoded');
    const credential = openaiVaultCredential({ resource, tokens: tokens.body, clientId: client.body.client_id, tokenEndpoint: server.token_endpoint });
    expect(credential).toMatchObject({ name: expect.stringContaining('/mcp/all'), auth: { type: 'mcp_oauth', mcp_server_url: resource, refresh: { token_endpoint: `${ORIGIN}/oauth/token`, client_id: client.body.client_id, token_endpoint_auth: { type: 'none' } } } });
    // OpenAI's refresh sends only what the credential holds: no resource, no scope.
    const r = credential.auth.refresh;
    const refreshed = await post('/oauth/token', new URLSearchParams({ grant_type: 'refresh_token', refresh_token: r.refresh_token, client_id: r.client_id }), 'application/x-www-form-urlencoded');
    expect(refreshed.status, JSON.stringify(refreshed.body)).toBe(200);
    expect(refreshed.body.scope).toBe('cronly:read');

    const [target, init] = storeRequest(OVAULT, credential, { apiKey: 'sk-test' });
    expect(target).toBe('https://api.openai.com/v1/vaults/vault_abc123/credentials');
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-test', 'OpenAI-Beta': 'agents=v1' });
    expect(JSON.parse(init.body).auth.mcp_server_url).toBe(resource);
    expect(() => checkOpenaiVaultId('vlt_x')).toThrow(/vault_/);
    const allowed = gatewayPolicy('agents-api').allowed_tools;
    expect(allowed).toContain('cronly_list_jobs');
    expect(allowed).not.toContain('hashbin_delete_content');
    expect(agentsApiMcpTool(resource, allowed)).toMatchObject({ type: 'mcp', transport: { type: 'http', server_url: resource }, connection_origin: 'service', allowed_tools: allowed });
  });
});

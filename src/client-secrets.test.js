import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';

// STATUS B17 VX6: confidential clients from dynamic registration (Copilot declarative agents,
// Copilot Studio, Power Platform). The secret is returned once and checked at the token endpoint,
// by Basic or in the body; PKCE is still required.

const REDIRECT = 'https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect';
const verifier = 'v'.repeat(50);
let env; let challenge;
beforeEach(async () => {
  env = await testEnv(); challenge = await sha256b64u(verifier);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

const token = (params, headers = {}) => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, headers: r.headers, body: await r.json() }));
const basic = (id, secret) => ({ Authorization: `Basic ${btoa(`${encodeURIComponent(id)}:${encodeURIComponent(secret)}`)}` });
const register = (method = 'client_secret_post') => call(env, 'POST', '/oauth/register', { body: { client_name: 'Copilot agent', redirect_uris: [REDIRECT], token_endpoint_auth_method: method } });

async function code(client_id, resource = `${ORIGIN}/mcp`) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id, redirect_uri: REDIRECT, response_type: 'code', code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource, approve: true } });
  expect(approved.status).toBe(200);
  return new URL(approved.body.redirect).searchParams.get('code');
}

describe('confidential clients (VX6)', () => {
  it('registers a client with a secret returned once, and says so in discovery', async () => {
    const reg = await register('client_secret_basic');
    expect(reg.status).toBe(201);
    expect(reg.body).toMatchObject({ token_endpoint_auth_method: 'client_secret_basic', client_secret_expires_at: 0 });
    expect(reg.body.client_secret).toMatch(/^dbacs_[0-9A-Z]{32}$/);
    // The client id carries only the secret's digest.
    expect(reg.body.client_id).not.toContain(reg.body.client_secret);
    const again = await register('client_secret_basic');
    expect(again.body.client_secret).not.toBe(reg.body.client_secret);
    const described = await call(env, 'GET', `/oauth/client?client_id=${encodeURIComponent(reg.body.client_id)}`);
    expect(described.body).toMatchObject({ registration: 'dcr', confidential: true });
    expect(JSON.stringify(described.body)).not.toContain('secret_hash');
    const server = (await call(env, 'GET', '/.well-known/oauth-authorization-server')).body;
    expect(server.token_endpoint_auth_methods_supported).toEqual(['none', 'client_secret_post', 'client_secret_basic']);
  });

  it('needs the secret at the token endpoint, in the body or by Basic, and PKCE still', async () => {
    const { client_id, client_secret } = (await register()).body;
    const params = c => ({ grant_type: 'authorization_code', code: c, redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/mcp` });
    // No secret, a wrong one, or both methods at once: invalid_client, and the code is not spent.
    const c1 = await code(client_id);
    expect((await token({ ...params(c1), client_id })).body.error).toBe('invalid_client');
    const wrong = await token({ ...params(c1), client_id, client_secret: 'dbacs_WRONG' });
    expect(wrong.status).toBe(401);
    expect((await token(params(c1), basic(client_id, 'nope'))).headers.get('WWW-Authenticate')).toMatch(/^Basic/);
    expect((await token({ ...params(c1), client_secret }, basic(client_id, client_secret))).body.error).toBe('invalid_client');
    expect((await token({ ...params(c1), client_id: 'dbamcp_other' }, basic(client_id, client_secret))).body.error).toBe('invalid_client');
    // PKCE is still checked.
    expect((await token({ ...params(c1), code_verifier: 'w'.repeat(50), client_id, client_secret })).body.error).toBe('invalid_grant');
    const c2 = await code(client_id);
    const viaBody = await token({ ...params(c2), client_id, client_secret });
    expect(viaBody.status).toBe(200);
    // Refresh by Basic (either method is accepted whichever was registered).
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: viaBody.body.refresh_token }, basic(client_id, client_secret));
    expect(refreshed.status).toBe(200);
    expect((await token({ grant_type: 'refresh_token', refresh_token: refreshed.body.refresh_token, client_id })).body.error).toBe('invalid_client');
  });

  it('connects a first-party site as a connector the same way', async () => {
    const { client_id, client_secret } = (await register()).body;
    const resource = 'https://hashbin.org/mcp';
    const got = await token({ grant_type: 'authorization_code', code: await code(client_id, resource), client_id, client_secret, redirect_uri: REDIRECT, code_verifier: verifier, resource });
    expect(got.status).toBe(200);
    expect(got.body.access_token).toBeTruthy();
    const refreshed = await token({ grant_type: 'refresh_token', refresh_token: got.body.refresh_token, client_id, client_secret });
    expect(refreshed.status).toBe(200);
  });

  it('leaves public clients as they were: a stray secret is ignored', async () => {
    const pub = (await call(env, 'POST', '/oauth/register', { body: { client_name: 'Public', redirect_uris: [REDIRECT] } })).body;
    expect(pub.client_secret).toBeUndefined();
    const got = await token({ grant_type: 'authorization_code', code: await code(pub.client_id), client_id: pub.client_id, client_secret: 'anything', redirect_uri: REDIRECT, code_verifier: verifier, resource: `${ORIGIN}/mcp` });
    expect(got.status).toBe(200);
  });
});

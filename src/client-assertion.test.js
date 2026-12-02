import { describe, it, expect, beforeEach } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { sha256b64u } from '../packages/verify/src/index.js';
import { clearCimdCache } from './auth/cimd.js';
import { clearAssertionKeys, ASSERTION_TYPE } from './auth/client-assertion.js';

// STATUS B17 VX6: private_key_jwt client assertions (RFC 7523) from CIMD clients with a key set,
// as ChatGPT's document declares (RS256, https://chatgpt.com/oauth/jwks.json, "none" also
// supported). Verified when sent; a refresh token issued with one is bound to the client's key.

const CHATGPT = 'https://chatgpt.com/oauth/client.json';
const JWKS = 'https://chatgpt.com/oauth/jwks.json';
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';
const SITE = 'https://hashbin.org/mcp';
const verifier = 'v'.repeat(50);
const b64u = bytes => Buffer.from(bytes).toString('base64url');
let env; let keys; let jwks; let fetches;

beforeEach(async () => {
  clearCimdCache(); clearAssertionKeys();
  env = await testEnv();
  keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  jwks = { keys: [{ ...(await crypto.subtle.exportKey('jwk', keys.publicKey)), kid: 'k1', use: 'sig', alg: 'RS256', key_ops: undefined, ext: undefined }] };
  fetches = [];
  const doc = { client_id: CHATGPT, redirect_uris: [REDIRECT], token_endpoint_auth_method: 'private_key_jwt', token_endpoint_auth_methods_supported: ['none', 'private_key_jwt'], token_endpoint_auth_signing_alg: 'RS256', jwks_uri: JWKS, client_name: 'ChatGPT' };
  env.CIMD_FETCH = async url => {
    fetches.push(String(url));
    const body = String(url) === CHATGPT ? doc : String(url) === JWKS ? jwks : null;
    return body ? Response.json(body, { headers: { 'Cache-Control': 'public, max-age=300' } }) : new Response('nope', { status: 404 });
  };
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
});

async function assertion(claims = {}, { key = keys.privateKey, kid = 'k1' } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const header = b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid }));
  const payload = b64u(JSON.stringify({ iss: CHATGPT, sub: CHATGPT, aud: `${ORIGIN}/oauth/token`, iat: now, exp: now + 300, jti: crypto.randomUUID(), ...claims }));
  const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, key, new TextEncoder().encode(`${header}.${payload}`));
  return { client_assertion_type: ASSERTION_TYPE, client_assertion: `${header}.${payload}.${b64u(new Uint8Array(sig))}` };
}
const form = params => worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params) }), env).then(async r => ({ status: r.status, body: await r.json() }));
async function code(resource = SITE) {
  const approved = await call(env, 'POST', '/oauth/authorize', { auth: 'alice', body: { client_id: CHATGPT, redirect_uri: REDIRECT, response_type: 'code', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', state: 's', resource, approve: true } });
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  return new URL(approved.body.redirect).searchParams.get('code');
}
const exchange = async (extra = {}) => form({ grant_type: 'authorization_code', code: await code(), client_id: CHATGPT, redirect_uri: REDIRECT, code_verifier: verifier, resource: SITE, ...extra });
const refresh = (token, extra = {}) => form({ grant_type: 'refresh_token', refresh_token: token, client_id: CHATGPT, resource: SITE, ...extra });

describe('private_key_jwt client assertions (VX6)', () => {
  it('keeps ChatGPT refresh stable and key-bound on DBA’s own MCP endpoint too', async () => {
    const resource = `${ORIGIN}/mcp`;
    const tokens = await form({ grant_type: 'authorization_code', code: await code(resource), client_id: CHATGPT, redirect_uri: REDIRECT, code_verifier: verifier, resource, ...(await assertion()) });
    expect(tokens.status).toBe(200);
    const params = { grant_type: 'refresh_token', refresh_token: tokens.body.refresh_token, client_id: CHATGPT, resource };
    expect((await form(params)).body.error).toBe('invalid_grant');
    for (let i = 0; i < 2; i++) {
      const renewed = await form({ ...params, ...(await assertion()) });
      expect(renewed.status).toBe(200);
      expect(renewed.body.refresh_token).toBe(tokens.body.refresh_token);
      const response = await worker.fetch(new Request(resource, { method: 'POST', headers: { Authorization: `Bearer ${renewed.body.access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }), env);
      expect(response.status).toBe(200);
      expect((await response.json()).result.tools.length).toBeGreaterThan(0);
    }
    const connected = await call(env, 'GET', '/api/v1/keys', { auth: 'alice' });
    const app = connected.body.items.find(k => k.kind === 'oauth');
    expect((await call(env, 'DELETE', `/api/v1/keys/${app.id}`, { auth: 'alice' })).status).toBe(200);
    expect((await form({ ...params, ...(await assertion()) })).body.error).toBe('invalid_grant');
  });

  it('a verified assertion binds the stable refresh token: later refreshes need one too', async () => {
    const tokens = await exchange(await assertion());
    expect(tokens.status, JSON.stringify(tokens.body)).toBe(200);
    expect(fetches).toEqual([CHATGPT, JWKS]);
    // ChatGPT keeps its refresh token (stable), so a copy of it alone must not work.
    expect((await refresh(tokens.body.refresh_token)).body.error).toBe('invalid_grant');
    const again = await refresh(tokens.body.refresh_token, await assertion());
    expect(again.status, JSON.stringify(again.body)).toBe(200);
    expect(again.body.refresh_token).toBe(tokens.body.refresh_token);
    // The key set is cached by its max-age: no fetch for the second assertion.
    expect(fetches).toEqual([CHATGPT, JWKS]);
  });

  it('a client that sends no assertion is unaffected', async () => {
    const tokens = await exchange();
    expect(tokens.status).toBe(200);
    expect((await refresh(tokens.body.refresh_token)).status).toBe(200);
    expect(fetches).toEqual([CHATGPT]);
  });

  it('refuses bad assertions with invalid_client, before the code is spent', async () => {
    const other = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
    const now = Math.floor(Date.now() / 1000);
    const c = await code();
    const params = { grant_type: 'authorization_code', code: c, client_id: CHATGPT, redirect_uri: REDIRECT, code_verifier: verifier, resource: SITE };
    for (const bad of [
      await assertion({}, { key: other.privateKey }),
      await assertion({ aud: 'https://elsewhere.example/token' }),
      await assertion({ iss: 'https://evil.example/client.json' }),
      await assertion({ exp: now - 120 }),
      await assertion({ exp: now + 7200 }),
      await assertion({}, { kid: 'unknown' }),
      { ...(await assertion()), client_assertion_type: 'urn:other' }
    ]) {
      const refused = await form({ ...params, ...bad });
      expect(refused.status, JSON.stringify(refused.body)).toBe(401);
      expect(refused.body.error).toBe('invalid_client');
    }
    // The issuer itself is also an acceptable audience; the code still works.
    expect((await form({ ...params, ...(await assertion({ aud: ORIGIN })) })).status).toBe(200);
  });

  it('only clients that publish a key set may use it, and never with a secret too', async () => {
    const dcr = await call(env, 'POST', '/oauth/register', { body: { client_name: 'x', redirect_uris: ['https://x.example/cb'] } });
    const refused = await form({ grant_type: 'refresh_token', refresh_token: 'dbar_x', client_id: dcr.body.client_id, ...(await assertion()) });
    expect(refused.body.error).toBe('invalid_client');
    expect((await form({ grant_type: 'refresh_token', refresh_token: 'dbar_x', client_id: CHATGPT, client_secret: 's', ...(await assertion()) })).body.error).toBe('invalid_client');
  });
});

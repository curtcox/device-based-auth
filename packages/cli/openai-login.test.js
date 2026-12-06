import { describe, it, expect } from 'vitest';
import { b64u } from '@devicebasedauth/verify';
import {
  OPENAI_PLAN_SCOPES, openaiAuthOrigin, discoverOpenaiAuth, registerOpenaiCliClient,
  openaiAuthorizeUrl, exchangeOpenaiCode, refreshOpenaiPlanToken, saveOpenaiPlanTokens,
  loadOpenaiPlanTokens, clearOpenaiPlanTokens, publicOpenaiPlanStatus, callOpenaiPlanResponses,
  extractStreamedText, draftInstructions
} from './openai-login.js';
import { UsageError } from './errors.js';

// STATUS B14 OA11 §14.4: local Sign in with ChatGPT plan tokens in the OS keychain (never sent to DBA).

function fakeJwt(payload) {
  return `${b64u(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64u(JSON.stringify(payload))}.${b64u('sig')}`;
}

function memoryStore() {
  const keychain = new Map();
  const disk = new Map();
  return {
    keychain,
    disk,
    secrets: {
      backend: 'macos-keychain',
      save: async (acct, val) => { keychain.set(acct, val); return true; },
      load: async acct => keychain.get(acct) ?? null,
      remove: async acct => { keychain.delete(acct); }
    },
    files: {
      readJson: async p => disk.get(p) ?? null,
      writeJson: async (p, v) => { disk.set(p, v); },
      remove: async p => { disk.delete(p); }
    },
    metaPath: '/tmp/profile/openai-plan.json',
    profileName: 'default'
  };
}

describe('dba openai login (OA11 §14.4)', () => {
  it('validates auth origins strictly', () => {
    expect(openaiAuthOrigin('https://auth.openai.com/x')).toBe('https://auth.openai.com');
    expect(openaiAuthOrigin('http://127.0.0.1:4000')).toBe('http://127.0.0.1:4000');
    expect(() => openaiAuthOrigin('http://auth.openai.com')).toThrow(UsageError);
    expect(() => openaiAuthOrigin('https://user:pass@auth.openai.com')).toThrow(UsageError);
  });

  it('runs discovery, DCR, PKCE authorize URL, code exchange, OS keychain storage, refresh and logout without touching disk with tokens', async () => {
    const calls = [];
    const fetcher = async (url, init = {}) => {
      const u = String(url);
      calls.push({ url: u, method: init.method || 'GET', body: init.body });
      if (u.endsWith('/.well-known/openid-configuration')) {
        return Response.json({
          issuer: 'https://auth.openai.com',
          authorization_endpoint: 'https://auth.openai.com/oauth/authorize',
          token_endpoint: 'https://auth.openai.com/oauth/token',
          registration_endpoint: 'https://auth.openai.com/oauth/register'
        });
      }
      if (u.endsWith('/oauth/register')) {
        const body = JSON.parse(init.body);
        expect(body.token_endpoint_auth_method).toBe('none');
        return Response.json({ client_id: 'cli_dcr_123' }, { status: 201 });
      }
      if (u.endsWith('/oauth/token')) {
        const form = new URLSearchParams(init.body);
        if (form.get('grant_type') === 'authorization_code') {
          expect(form.get('code_verifier')).toBe('ver_123');
          return Response.json({
            access_token: 'oa_plan_access_1',
            refresh_token: 'oa_plan_refresh_1',
            id_token: fakeJwt({ sub: 'user-42', email: 'alice@example.com' }),
            scope: OPENAI_PLAN_SCOPES,
            expires_in: 3600
          });
        }
        if (form.get('grant_type') === 'refresh_token') {
          expect(form.get('refresh_token')).toBe('oa_plan_refresh_1');
          return Response.json({
            access_token: 'oa_plan_access_2',
            refresh_token: 'oa_plan_refresh_2',
            expires_in: 3600
          });
        }
      }
      return new Response('nope', { status: 404 });
    };

    const meta = await discoverOpenaiAuth('https://auth.openai.com', fetcher);
    const clientId = await registerOpenaiCliClient(meta.registration_endpoint, 'http://127.0.0.1:4321/callback', fetcher);
    expect(clientId).toBe('cli_dcr_123');

    const authUrl = new URL(openaiAuthorizeUrl(meta.authorization_endpoint, {
      clientId, redirectUri: 'http://127.0.0.1:4321/callback', challenge: 'chal_abc', state: 'st_1'
    }));
    expect(authUrl.searchParams.get('code_challenge_method')).toBe('S256');
    expect(authUrl.searchParams.get('scope')).toContain('chatgpt.tokens.use.direct');

    const t0 = Date.UTC(2026, 11, 6, 12, 0, 0);
    const exchanged = await exchangeOpenaiCode(meta.token_endpoint, {
      code: 'code_xyz', clientId, redirectUri: 'http://127.0.0.1:4321/callback', verifier: 'ver_123'
    }, fetcher, t0);

    const store = memoryStore();
    const saved = await saveOpenaiPlanTokens({ ...exchanged, issuer: meta.issuer }, store);
    expect(saved.storage).toBe('macos-keychain');

    // Disk metadata never contains access_token or refresh_token!
    const onDisk = JSON.stringify(store.disk.get(store.metaPath));
    expect(onDisk).not.toContain('oa_plan_access_1');
    expect(onDisk).not.toContain('oa_plan_refresh_1');
    expect(store.keychain.get('openai-plan:default')).toContain('oa_plan_access_1');

    const loaded = await loadOpenaiPlanTokens(store);
    expect(loaded.access_token).toBe('oa_plan_access_1');
    expect(loaded.email).toBe('alice@example.com');

    // Redacted status never leaks tokens
    const status = publicOpenaiPlanStatus(loaded, t0);
    expect(status).toMatchObject({ signed_in: true, email: 'alice@example.com', expired: false, has_refresh_token: true, storage: 'macos-keychain' });
    expect(JSON.stringify(status)).not.toContain('oa_plan_');

    // Still fresh -> no refresh call
    const fresh = await refreshOpenaiPlanToken(loaded, fetcher, t0 + 1000);
    expect(fresh.refreshed).toBe(false);

    // Near expiry -> refreshes and rotates refresh_token
    const rotated = await refreshOpenaiPlanToken(loaded, fetcher, t0 + 3580_000);
    expect(rotated.refreshed).toBe(true);
    expect(rotated.record.access_token).toBe('oa_plan_access_2');
    expect(rotated.record.refresh_token).toBe('oa_plan_refresh_2');

    // Logout removes both keychain secret and metadata file
    expect((await clearOpenaiPlanTokens(store)).cleared).toBe(true);
    expect(store.keychain.size).toBe(0);
    expect(store.disk.size).toBe(0);
    expect(await loadOpenaiPlanTokens(store)).toBeNull();
  });

  it('enforces store:false and stream:true on local Responses calls and assembles SSE deltas', async () => {
    let sentBody = null;
    const sse = [
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"[{\\"actions\\":["}',
      '',
      'event: response.output_text.delta',
      'data: {"type":"response.output_text.delta","delta":"\\"hashbin:content:write\\"]}]"}',
      '',
      'data: [DONE]'
    ].join('\n');

    const text = await callOpenaiPlanResponses({
      accessToken: 'oa_plan_tok',
      model: 'gpt-5-mini',
      instructions: draftInstructions('grant'),
      input: 'publish to hashbin',
      fetch: async (url, init) => {
        expect(url).toBe('https://api.openai.com/v1/responses');
        expect(init.headers.Authorization).toBe('Bearer oa_plan_tok');
        sentBody = JSON.parse(init.body);
        return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
      }
    });
    expect(sentBody).toMatchObject({ store: false, stream: true, model: 'gpt-5-mini' });
    expect(text).toBe('[{"actions":["hashbin:content:write"]}]');
    expect(extractStreamedText('{"output_text":"hello"}')).toBe('hello');
    expect(() => draftInstructions('other')).toThrow(UsageError);
  });
});

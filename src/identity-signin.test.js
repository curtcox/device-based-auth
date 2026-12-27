import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { b64u, decodeJws } from '../packages/verify/src/jose.js';
import { generateKeyPair } from '../packages/verify/src/index.js';
import { LINK_STATE_MS } from './services/identity-signin.js';
import { CLAUDE_ISSUER } from './services/claude-oauth.js';

// task B17 VX7 (B12 GH2, B15 MS3, B16 GO3): vendor sign-in adapters link identities through the
// operator apps' OAuth clients, with a one-time account-bound state and PKCE.

const TENANT = '11111111-2222-3333-4444-555555555555';
const OID = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
let env; let gh; let graph; let google; let t; const realNow = Date.now;

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  gh = await createFakeGithub({ now: () => t });
  graph = createFakeGraph({ now: () => t });
  google = createFakeGoogle({ now: () => t });
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ github_app: true, microsoft_operator_app: true, google_operator_client: true }),
    GITHUB_CLIENT_ID: gh.clientId, GITHUB_CLIENT_SECRET: gh.clientSecret,
    MS_OPERATOR_CLIENT_ID: graph.clientId, MS_OPERATOR_CLIENT_SECRET: graph.clientSecret,
    GOOGLE_OPERATOR_CLIENT_ID: google.clientId, GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret,
    PROVIDER_FETCH: async (url, init) => (await gh.fetcher(url, init)) ?? (await graph.fetcher(url, init)) ?? (await google.fetcher(url, init)) ?? new Response('no network', { status: 599 })
  });
});
afterEach(() => { Date.now = realNow; });

const start = (provider, auth = 'alice', extra = {}) => call(env, 'POST', '/api/v1/identities/link', { auth, body: { provider, ...extra } });
const finish = (state, code, auth = 'alice', extra = {}) => call(env, 'POST', '/api/v1/identities/link/finish', { auth, body: { state, code, ...extra } });
const challenge = async verifier => b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
const sentForm = (fake, path) => {
  const r = fake.requests.find(x => x.url.includes(path) && x.method === 'POST');
  return r.body ?? Object.fromEntries(new URLSearchParams(r.rawBody).entries());
};

describe('vendor sign-in adapters (VX7)', () => {
  it('links a GitHub user by id with PKCE and keeps no token', async () => {
    const started = await start('github');
    expect(started.status, JSON.stringify(started.body)).toBe(200);
    const url = new URL(started.body.authorize_url);
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('state')).toBe(started.body.state);
    expect(url.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/app.html`);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    gh.addOAuthCode('gh_code', { user: { id: 583231, login: 'octocat' } });
    const linked = await finish(started.body.state, 'gh_code');
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(linked.body).toMatchObject({ provider: 'github', instance: 'github.com', subject: '583231', display: { login: 'octocat' }, created: true });
    const sent = sentForm(gh, '/login/oauth/access_token');
    expect(await challenge(sent.code_verifier)).toBe(url.searchParams.get('code_challenge'));
    // The user token was deleted at GitHub right after reading /user.
    expect(gh.requests.some(r => r.method === 'DELETE' && r.url.endsWith(`/applications/${gh.clientId}/token`))).toBe(true);
    expect([...gh.revokedTokens].some(x => x.startsWith('ghu_'))).toBe(true);
    // The state was used: posting it again links nothing.
    gh.addOAuthCode('gh_code2', { user: { id: 7, login: 'mallory' } });
    expect((await finish(started.body.state, 'gh_code2')).body.code).toBe('invalid_state');
    expect((await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items.map(i => i.subject)).toEqual(['583231']);
  });

  it('links a Microsoft work account by tenant and object id from the ID token', async () => {
    const started = await start('microsoft');
    const url = new URL(started.body.authorize_url);
    expect(url.searchParams.get('scope')).toBe('openid profile email');
    graph.addCode('ms_code', { user: { id: OID, userPrincipalName: 'alice@contoso.example' }, tid: TENANT });
    const linked = await finish(started.body.state, 'ms_code');
    expect(linked.status, JSON.stringify(linked.body)).toBe(200);
    expect(linked.body).toMatchObject({ provider: 'microsoft', instance: TENANT, subject: OID, display: { upn: 'alice@contoso.example' } });
    expect(await challenge(sentForm(graph, '/oauth2/v2.0/token').code_verifier)).toBe(url.searchParams.get('code_challenge'));
  });

  it('links a Google account by sub, showing the email only when verified, and revokes the token', async () => {
    const one = await start('google');
    google.addCode('go_code', { user: { sub: '109876543210987654321', email: 'alice@workspace.example', email_verified: true } });
    expect((await finish(one.body.state, 'go_code')).body).toMatchObject({ provider: 'google', instance: 'accounts.google.com', subject: '109876543210987654321', display: { email: 'alice@workspace.example' } });
    expect(google.revokedTokens.size).toBe(1);
    // Bob's Google account says its email is unverified: linked without it.
    const two = await start('google', 'bob');
    google.addCode('go_bob', { user: { sub: '222', email: 'bob@elsewhere.example', email_verified: false } });
    expect((await finish(two.body.state, 'go_bob', 'bob')).body).toMatchObject({ subject: '222', display: {} });
  });

  it('never links a code from a state another account started, or one that expired', async () => {
    const mallory = await start('github', 'bob');
    gh.addOAuthCode('evil', { user: { id: 666, login: 'mallory' } });
    // Alice is tricked into posting Bob's sign-in: the state is not hers.
    expect((await finish(mallory.body.state, 'evil')).body.code).toBe('invalid_state');
    expect((await finish('A'.repeat(32), 'evil')).body.code).toBe('invalid_state');
    expect((await finish('short', 'evil')).body.code).toBe('invalid_state');
    expect((await call(env, 'GET', '/api/v1/identities', { auth: 'alice' })).body.items).toHaveLength(0);
    // Bob's own state still works for Bob.
    expect((await finish(mallory.body.state, 'evil', 'bob')).status).toBe(200);
    const late = await start('github');
    t += LINK_STATE_MS + 1;
    gh.addOAuthCode('late', { user: { id: 8, login: 'late' } });
    expect((await finish(late.body.state, 'late')).body.code).toBe('invalid_state');
    // An identity already on Bob's account cannot also be linked to Alice's.
    const again = await start('github');
    gh.addOAuthCode('evil2', { user: { id: 666, login: 'mallory' } });
    expect((await finish(again.body.state, 'evil2')).body.code).toBe('identity_linked_elsewhere');
  });

  it('refuses providers that are off or unconfigured and redirects off this origin', async () => {
    expect((await start('gitlab')).body.code).toBe('invalid_provider');
    expect((await start('github', 'alice', { redirect_uri: 'https://evil.example/cb' })).body.code).toBe('invalid_redirect_uri');
    expect((await start('github', 'alice', { redirect_uri: `${ORIGIN}/app.html#x` })).body.code).toBe('invalid_redirect_uri');
    expect((await start('github', 'alice', { redirect_uri: `${ORIGIN}/link-done.html` })).body.redirect_uri).toBe(`${ORIGIN}/link-done.html`);
    env.PROVIDER_FLAGS = JSON.stringify({ github_app: true });
    expect((await start('google')).status).toBe(503);
    delete env.GITHUB_CLIENT_SECRET;
    expect((await start('github')).body.code).toBe('provider_not_configured');
  });

  it('keeps at most five sign-ins waiting per account', async () => {
    const states = [];
    for (let i = 0; i < 6; i++) { states.push((await start('github')).body.state); t += 1000; }
    gh.addOAuthCode('code1', { user: { id: 1, login: 'one' } });
    expect((await finish(states[0], 'code1')).body.code).toBe('invalid_state');
    expect((await finish(states[5], 'code1')).status).toBe(200);
  });

  it('links ChatGPT (openai_signin) and Claude (anthropic_signin) by OIDC ID token with nonce, PKCE, and token revocation', async () => {
    const pair = await generateKeyPair(true);
    const wlKeys = JSON.stringify([{ kid: 'wl-1', alg: 'ES256', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) }]);
    const fakeJwt = payload => `${b64u(new TextEncoder().encode(JSON.stringify({ alg: 'RS256' })))}.${b64u(new TextEncoder().encode(JSON.stringify(payload)))}.sig`;
    const seen = { openaiRevoked: [], anthropicRevoked: [], anthropicAssertion: null };
    let openaiClaims = null; let anthropicClaims = null;
    env.OPENAI_SIGNIN_CLIENT_ID = 'oa_client_1';
    env.ANTHROPIC_OAUTH_CLIENT_ID = 'cl_client_1';
    env.WORKLOAD_KEYS = wlKeys;
    env.PROVIDER_FLAGS = JSON.stringify({ github_app: true, microsoft_operator_app: true, google_operator_client: true, openai_signin: true, anthropic_signin: true });
    env.PROVIDER_FETCH = async (url, init) => {
      const href = String(url);
      const p = Object.fromEntries(new URLSearchParams(init?.body || ''));
      if (href === 'https://auth.openai.com/oauth/token') {
        return Response.json({ access_token: 'oa_at_1', id_token: fakeJwt(openaiClaims) });
      }
      if (href === 'https://auth.openai.com/oauth/revoke') {
        seen.openaiRevoked.push(p.token);
        return new Response(null, { status: 200 });
      }
      if (href === 'https://auth.claude.com/v1/oauth/token') {
        seen.anthropicAssertion = p.client_assertion; seen.anthropicSecret = p.client_secret;
        return Response.json({ access_token: 'cl_at_1', id_token: fakeJwt(anthropicClaims) });
      }
      if (href === 'https://auth.claude.com/v1/oauth/revoke') {
        seen.anthropicRevoked.push(p.token);
        return new Response(null, { status: 200 });
      }
      return new Response('no network', { status: 599 });
    };

    // Sign in with ChatGPT: verified email + nonce checked + token revoked.
    const oaStart = await start('openai');
    expect(oaStart.status, JSON.stringify(oaStart.body)).toBe(200);
    const oaUrl = new URL(oaStart.body.authorize_url);
    expect(oaUrl.origin + oaUrl.pathname).toBe('https://auth.openai.com/oauth/authorize');
    const oaNonce = oaUrl.searchParams.get('nonce');
    openaiClaims = { iss: 'https://auth.openai.com', aud: 'oa_client_1', sub: 'user-oa|42', nonce: oaNonce, email: 'alice@openai.example', email_verified: true, exp: Math.floor(t / 1000) + 300 };
    const oaLinked = await finish(oaStart.body.state, 'oa_code');
    expect(oaLinked.status, JSON.stringify(oaLinked.body)).toBe(200);
    expect(oaLinked.body).toMatchObject({ provider: 'openai', instance: 'chatgpt.com', subject: 'user-oa|42', display: { email: 'alice@openai.example' } });
    expect(seen.openaiRevoked).toEqual(['oa_at_1']);

    // Wrong nonce is refused without linking.
    const oaBad = await start('openai', 'bob');
    openaiClaims = { iss: 'https://auth.openai.com', aud: 'oa_client_1', sub: 'user-oa|99', nonce: 'wrong-nonce', email: 'bob@openai.example', email_verified: true, exp: Math.floor(t / 1000) + 300 };
    expect((await finish(oaBad.body.state, 'oa_code', 'bob')).body.code).toBe('identity_signin_failed');

    // Claude sign-in: WIF client assertion + nonce checked + unverified email omitted + token revoked.
    const clStart = await start('anthropic');
    expect(clStart.status, JSON.stringify(clStart.body)).toBe(200);
    const clUrl = new URL(clStart.body.authorize_url);
    expect(clUrl.origin + clUrl.pathname).toBe('https://auth.claude.com/oauth/authorize');
    const clNonce = clUrl.searchParams.get('nonce');
    anthropicClaims = { iss: 'https://identity.anthropic.com/users', aud: 'cl_client_1', sub: 'usr_claude_7', nonce: clNonce, email: 'alice@claude.example', email_verified: false, exp: Math.floor(t / 1000) + 300 };
    const clLinked = await finish(clStart.body.state, 'cl_code', 'alice', { iss: CLAUDE_ISSUER });
    expect(clLinked.status, JSON.stringify(clLinked.body)).toBe(200);
    expect(clLinked.body).toMatchObject({ provider: 'anthropic', instance: 'claude.ai', subject: 'usr_claude_7', display: {} });
    expect(seen.anthropicAssertion).toBeTruthy();
    expect(decodeJws(seen.anthropicAssertion).payload).toMatchObject({ sub: 'dba:operator:anthropic', aud: 'https://auth.claude.com' });
    expect(seen.anthropicRevoked).toEqual(['cl_at_1']);

    // The app's client secret takes the place of an assertion.
    env.ANTHROPIC_OAUTH_CLIENT_SECRET = 'cl_secret';
    const again = await start('anthropic', 'bob');
    anthropicClaims = { ...anthropicClaims, sub: 'opaque:usr/8+=', nonce: new URL(again.body.authorize_url).searchParams.get('nonce'), email_verified: true };
    expect((await finish(again.body.state, 'cl_code', 'bob', { iss: CLAUDE_ISSUER })).body).toMatchObject({ subject: 'opaque:usr/8+=', display: { email: 'alice@claude.example' } });
    expect(seen).toMatchObject({ anthropicSecret: 'cl_secret', anthropicAssertion: undefined });
    // A return that names no issuer, or another, is not from Claude.
    for (const extra of [{}, { iss: 'https://evil.example' }]) {
      const { state } = (await start('anthropic', 'carol')).body;
      expect((await finish(state, 'cl_code', 'carol', extra)).body.code).toBe('identity_signin_failed');
    }
  });
});

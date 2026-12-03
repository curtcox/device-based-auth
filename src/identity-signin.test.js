import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, ORIGIN } from '../test-utils/env.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { b64u } from '../packages/verify/src/jose.js';
import { LINK_STATE_MS } from './services/identity-signin.js';

// STATUS B17 VX7 (B12 GH2, B15 MS3, B16 GO3): vendor sign-in adapters link identities through the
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
const finish = (state, code, auth = 'alice') => call(env, 'POST', '/api/v1/identities/link/finish', { auth, body: { state, code } });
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
});

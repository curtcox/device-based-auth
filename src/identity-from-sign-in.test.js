import { beforeEach, describe, expect, it } from 'vitest';
import { call, testEnv } from '../test-utils/env.js';
import { clerkToken as token, signedInAs as as } from '../test-utils/clerk.js';

// ^link-buttons: Google and GitHub accounts linked through the sign-in service (Clerk), which has the
// vendor's own proof, so that no app needs registering at either.

const verified = { status: 'verified' };
const google = (id, email, more = {}) => ({ provider: 'oauth_google', provider_user_id: id, email_address: email, username: null, verification: verified, ...more });
const github = (id, username, more = {}) => ({ provider: 'oauth_github', provider_user_id: id, email_address: `${username}@example.com`, username, verification: verified, ...more });

let env; let users;
beforeEach(async () => {
  users = {
    user_ann: { external_accounts: [google('1090', 'Ann@example.com')], email_addresses: [{ id: 'e', email_address: 'ann@example.com', verification: verified }] },
    user_hub: { external_accounts: [github('583231', 'octocat')] },
    user_bob: { external_accounts: [google('2000', 'bob@example.com')] }
  };
  env = Object.assign(await testEnv(), {
    CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async given => JSON.parse(atob(given)),
    CLERK_FETCH: async url => { const user = users[url.split('/users/')[1].split('/')[0]]; return user ? Response.json({ email_addresses: [], ...user }) : new Response('down', { status: 503 }); }
  });
  for (const sub of ['user_ann', 'user_bob']) expect((await call(env, 'POST', '/api/v1/account', as(sub))).body.opened).toBe(true);
});
const link = (body, who = as('user_ann')) => call(env, 'POST', '/api/v1/identities/link/sign-in', { ...who, body });
const linked = async (who = as('user_ann')) => (await call(env, 'GET', '/api/v1/identities', who)).body.items.map(i => `${i.provider} ${i.subject}`);

describe('linking the account behind a sign-in (^link-buttons)', () => {
  it('links the Google account that opens this account, by Google\'s id', async () => {
    const { status, body } = await link({ provider: 'google' });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({ provider: 'google', instance: 'accounts.google.com', subject: '1090', display: { email: 'Ann@example.com' }, created: true });
    // Pressed again, there is no other to link: the owner signs in with the one they mean.
    expect((await link({ provider: 'google' })).body.code).toBe('sign_in_to_link');
    expect(await linked()).toEqual(['google 1090']);
  });

  it('links the GitHub account of a sign-in made for it, which does not then open this account', async () => {
    expect((await link({ provider: 'github' })).body.code).toBe('sign_in_to_link');
    expect((await link({ provider: 'github', session_token: token('user_hub') })).body).toMatchObject({ provider: 'github', instance: 'github.com', subject: '583231', display: { login: 'octocat' }, created: true });
    expect(await linked()).toEqual(['github 583231']);
    expect((await call(env, 'GET', '/api/v1/account/clerk-link', as('user_ann'))).body.items.map(i => i.id)).toEqual(['user_ann']);
    // Nor was an account opened for it.
    expect(env.ACCOUNTS.objects.get('user_hub')?.storage.rows.size ?? 0).toBe(0);
  });

  it('refuses a sign-in with another company, an old one, and one that is not a session', async () => {
    expect((await link({ provider: 'google', session_token: token('user_hub') })).body.code).toBe('wrong_sign_in');
    expect((await link({ provider: 'github', session_token: token('user_hub', { fva: [11, -1] }) })).body.code).toBe('old_sign_in');
    expect((await link({ provider: 'github', session_token: token('user_hub', { fva: undefined }) })).body.code).toBe('old_sign_in');
    expect((await link({ provider: 'github', session_token: 7 })).body.code).toBe('invalid_request');
    env.CLERK_VERIFY_TOKEN = async given => { const claims = JSON.parse(atob(given)); if (claims.sub === 'user_hub') throw new Error('bad signature'); return claims; };
    expect((await link({ provider: 'github', session_token: token('user_hub') })).body.code).toBe('invalid_auth');
    expect(await linked()).toEqual([]);
  });

  it('takes only an account the vendor confirmed, and shows only an address that was verified', async () => {
    users.user_ann.external_accounts = [google('1090', 'ann@example.com', { verification: { status: 'unverified' } })];
    expect((await link({ provider: 'google' })).body.code).toBe('sign_in_to_link');
    users.user_ann.external_accounts = [google('1090', 'ann@example.com', { verification: null }), google(null, 'ann@example.com')];
    expect((await link({ provider: 'google' })).body.code).toBe('sign_in_to_link');
    users.user_ann = { external_accounts: [google('1090', 'other@example.com')] };
    expect((await link({ provider: 'google' })).body).toMatchObject({ subject: '1090', display: {} });
  });

  it('never picks between two, nor takes one linked to another account', async () => {
    users.user_ann.external_accounts.push(google('1091', 'ann@work.example'));
    expect((await link({ provider: 'google' })).body.code).toBe('sign_in_to_link');
    expect((await link({ provider: 'google', session_token: token('user_ann') })).body.code).toBe('wrong_sign_in');
    expect((await link({ provider: 'google' }, as('user_bob'))).body.created).toBe(true);
    expect((await link({ provider: 'google', session_token: token('user_bob') })).body.code).toBe('identity_linked_elsewhere');
  });

  it('needs a recent sign-in, a known vendor, and a service that answers', async () => {
    expect((await link({ provider: 'google' }, as('user_ann', { fva: [11, -1] }))).body.code).toBe('reverification_required');
    expect((await link({ provider: 'microsoft' })).body.code).toBe('invalid_provider');
    expect((await link({ provider: 'constructor' })).body.code).toBe('invalid_provider');
    delete users.user_ann;
    expect(await link({ provider: 'google' })).toMatchObject({ status: 502, body: { code: 'clerk_unavailable' } });
  });

  it('says in the public configuration how each vendor links here', async () => {
    const ways = async () => (await call(env, 'GET', '/api/public/config')).body.link_identities;
    expect(await ways()).toEqual({ google: 'sign_in', github: 'sign_in' });
    // Turned on without its settings, Claude cannot link; the operator's own Google app comes before the sign-in.
    Object.assign(env, { PROVIDER_FLAGS: JSON.stringify({ anthropic_signin: true, google_operator_client: true }), GOOGLE_OPERATOR_CLIENT_ID: 'g', GOOGLE_OPERATOR_CLIENT_SECRET: 's' });
    expect(await ways()).toEqual({ google: 'vendor', github: 'sign_in' });
    Object.assign(env, { ANTHROPIC_OAUTH_CLIENT_ID: 'clid_1', ANTHROPIC_OAUTH_CLIENT_SECRET: 's' });
    expect(await ways()).toEqual({ google: 'vendor', github: 'sign_in', anthropic: 'vendor' });
    for (const name of ['CLERK_SECRET_KEY', 'PROVIDER_FLAGS']) delete env[name];
    expect(await ways()).toEqual({});
    expect((await link({ provider: 'google' }, { auth: 'alice' })).body.code).toBe('provider_not_configured');
  });
});

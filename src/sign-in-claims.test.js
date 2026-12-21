// A site may ask for a name, a verified email address and a GitHub login; it receives only the
// values the person agreed to, and is told who verified them (^sign-in-claims-build).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { rpc } from './utils/rpc.js';
import { decodeJws, sha256b64u } from '../packages/verify/src/index.js';

const redirect_uri = 'https://cronly.org/auth/dba/callback';
const verifier = 'v'.repeat(50);
const ALL = 'openid profile email github';
let env;

beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
  await rpc(env.ACCOUNTS, 'alice', 'init', { account: 'alice', email: 'alice@example.org' });
  await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: { provider: 'github', subject: '583231', display: { login: 'octocat' } } });
});

const approve = async (scope, share, auth = 'alice') => call(env, 'POST', '/oauth/authorize', { auth, body: { client_id: 'cronly.org', redirect_uri, response_type: 'code', scope, code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256', approve: true, ...(share === undefined ? {} : { share }) } });

/** Sign in; the ID token's claims, userinfo, and the scope the site was granted. */
async function signIn(scope, share, auth) {
  const approved = await approve(scope, share, auth);
  expect(approved.status, JSON.stringify(approved.body)).toBe(200);
  const code = new URL(approved.body.redirect).searchParams.get('code');
  const response = await worker.fetch(new Request(`${ORIGIN}/oauth/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri, client_id: 'cronly.org', code_verifier: verifier }) }), env);
  const tokens = await response.json();
  expect(response.status, JSON.stringify(tokens)).toBe(200);
  return { id: decodeJws(tokens.id_token).payload, info: (await call(env, 'GET', '/oauth/userinfo', { auth: `Bearer ${tokens.access_token}` })).body, scope: tokens.scope };
}

describe('sign-in claims', () => {
  it('gives the site every value the person agreed to, saying who verified it', async () => {
    const { id, info, scope } = await signIn(ALL, { name: ' Alice A. ', email: 'alice@example.org', github: 'octocat' });
    const claims = { name: 'Alice A.', name_verified: false, email: 'alice@example.org', email_verified: true, email_verified_by: 'clerk', github: { id: '583231', login: 'octocat', verified_by: 'github.com', verified_at: expect.any(Number) } };
    expect(id).toMatchObject({ sub: 'alice', ...claims });
    expect(info).toEqual({ sub: 'alice', acct: 'alice', ...claims });
    expect(scope).toBe(ALL);
  });

  it('gives nothing the person did not agree to, and says which scopes were declined', async () => {
    const none = await signIn(ALL);
    expect(none.info).toEqual({ sub: 'alice', acct: 'alice' });
    for (const claim of ['name', 'email', 'email_verified', 'github']) expect(none.id[claim]).toBeUndefined();
    expect(none.scope).toBe('openid profile');
    const some = await signIn(ALL, { email: 'alice@example.org' });
    expect(some.info).toEqual({ sub: 'alice', acct: 'alice', email: 'alice@example.org', email_verified: true, email_verified_by: 'clerk' });
    expect(some.scope).toBe('openid profile email');
  });

  it('names devicebasedauth.org for an address it verified itself', async () => {
    const storage = env.ACCOUNTS.get('alice').storage;
    await storage.put('profile', { ...await storage.get('profile'), email_source: 'verified' });
    expect((await signIn('openid email', { email: 'alice@example.org' })).id.email_verified_by).toBe('devicebasedauth.org');
  });

  it('refuses values that are not the account\'s, that the site did not ask for, or that hide text', async () => {
    const refused = async (scope, share, auth) => { const r = await approve(scope, share, auth); return [r.status, r.body.code]; };
    expect(await refused(ALL, { email: 'mallory@example.org' })).toEqual([409, 'share_changed']);
    expect(await refused(ALL, { github: 'torvalds' })).toEqual([409, 'share_changed']);
    expect(await refused(ALL, { github: 'octocat' }, 'bob')).toEqual([409, 'share_changed']);
    for (const [scope, share] of [['openid', { email: 'alice@example.org' }], ['openid email', { name: 'Alice' }], [ALL, { phone: '1' }], [ALL, { toString: 'x' }], [ALL, ['name']], [ALL, 'name'], [ALL, { name: '' }], [ALL, { name: 5 }], [ALL, { name: 'a'.repeat(101) }], [ALL, { name: 'Al\u202eice' }], [ALL, { name: 'a\nb' }]]) {
      expect(await refused(scope, share), JSON.stringify([scope, share])).toEqual([400, 'invalid_share']);
    }
  });
});

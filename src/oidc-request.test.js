// A site can name the one account a sign-in must be (OpenID Connect `claims`, `id_token_hint`), and
// ask for an answer without a screen (`prompt=none`) (todo/right_account.md ^ra-site).
import { beforeEach, describe, expect, it } from 'vitest';
import { testEnv, call, worker, ORIGIN } from '../test-utils/env.js';
import { decodeJws, sha256b64u } from '../packages/verify/src/index.js';

const redirect_uri = 'https://cronly.org/auth/dba/callback';
const verifier = 'v'.repeat(50);
const naming = (value, more = {}) => JSON.stringify({ id_token: { sub: { essential: true, value }, ...more } });
let env; let base;

beforeEach(async () => {
  env = await testEnv();
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'operator', body: { amount_microdollars: 1_000_000 } });
  base = { client_id: 'cronly.org', redirect_uri, response_type: 'code', scope: 'openid', state: 'st', code_challenge: await sha256b64u(verifier), code_challenge_method: 'S256' };
});

/** Where a browser is sent when it opens the authorization endpoint with these parameters. */
async function open(params) {
  const response = await worker.fetch(new Request(`${ORIGIN}/oauth/authorize?${new URLSearchParams({ ...base, ...params })}`), env);
  expect(response.status).toBe(302);
  return new URL(response.headers.get('Location'));
}
const back = url => ({ to: url.origin + url.pathname, ...Object.fromEntries(url.searchParams) });
const approve = (params, auth = 'alice') => call(env, 'POST', '/oauth/authorize', { auth, body: { ...base, approve: true, ...params } });
const answer = async (params, auth) => { const { status, body } = await approve(params, auth); return status === 200 ? { ...back(new URL(body.redirect)), denied: body.denied } : { status, code: body.code }; };

/** An ID token cronly.org got for this account. */
async function idToken(auth = 'alice') {
  const { code } = await answer({}, auth);
  const { body } = await call(env, 'POST', '/oauth/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri, client_id: 'cronly.org', code_verifier: verifier }).toString() });
  return body;
}

describe('a site that names the account', () => {
  it('gets a code for that account and an error for any other, which it is not told', async () => {
    for (const claims of [naming('alice'), JSON.parse(naming('alice')), JSON.stringify({ userinfo: { sub: { value: 'alice' } } }), JSON.stringify({ id_token: { sub: { values: ['alice'] } } })]) {
      expect((await answer({ claims })).code).toMatch(/^dbac_/);
      const refused = await answer({ claims }, 'bob');
      expect(refused).toMatchObject({ to: redirect_uri, error: 'login_required', state: 'st', iss: ORIGIN, denied: 'account_mismatch' });
      expect(refused.code).toBeUndefined();
      expect(JSON.stringify(refused)).not.toContain('bob');
    }
    expect((await answer({ sub: 'alice' }, 'bob')).error).toBe('login_required');
  });

  it('takes an ID token it was given before, also an expired one, but nothing else this service signs', async () => {
    const { id_token, access_token } = await idToken();
    const realNow = Date.now;
    try {
      Date.now = () => realNow() + 90 * 86400000;
      expect((await answer({ id_token_hint: id_token })).code).toMatch(/^dbac_/);
      expect((await answer({ id_token_hint: id_token }, 'bob')).error).toBe('login_required');
    } finally { Date.now = realNow; }
    const [head, body, signature] = id_token.split('.');
    const forged = [head, Buffer.from(JSON.stringify({ ...decodeJws(id_token).payload, acct: 'bob' })).toString('base64url'), signature].join('.');
    for (const id_token_hint of [forged, access_token, `${head}.${body}`, 'x', '']) expect(await answer({ id_token_hint })).toEqual({ status: 400, code: 'invalid_request' });
  });

  it('refuses a request it cannot read as one account', async () => {
    for (const params of [{ claims: '{' }, { claims: '[]' }, { claims: 'null' }, { claims: naming(7) }, { claims: naming('a b') }, { claims: JSON.stringify({ id_token: { sub: { values: ['alice', 'bob'] } } }) }, { claims: naming('alice'), sub: 'bob' }]) {
      expect(await answer(params), JSON.stringify(params)).toEqual({ status: 400, code: 'invalid_request' });
    }
    // Asking for the sub without a value, or for claims this service leaves to the person, changes nothing.
    for (const claims of ['{}', JSON.stringify({ id_token: { sub: null, email: { essential: true } }, other: 1 })]) expect((await answer({ claims })).code).toMatch(/^dbac_/);
  });

  it('holds the sign-in to an essential acr, as acr_values does', async () => {
    const gated = { acr: { essential: true, value: 'urn:devicebasedauth.org:acr:gated' } };
    expect((await answer({ claims: naming('alice', gated) })).denied).toBe('acr_not_met');
    expect((await answer({ claims: naming('alice', { acr: { ...gated.acr, essential: false } }) })).code).toMatch(/^dbac_/);
  });
});

describe('the authorization endpoint', () => {
  it('sends the browser on with the account as sub, and no ID token in the address', async () => {
    const { id_token } = await idToken();
    for (const asked of [{ claims: naming('alice') }, { id_token_hint: id_token }, { claims: naming('alice'), id_token_hint: id_token }]) {
      const page = await open({ ...asked, login_hint: 'alice' });
      expect(back(page)).toEqual({ to: `${ORIGIN}/authorize.html`, ...base, sub: 'alice', login_hint: 'alice' });
    }
    expect(back(await open({ prompt: 'select_account' }))).toEqual({ to: `${ORIGIN}/authorize.html`, ...base, prompt: 'select_account' });
  });

  it('answers prompt=none at once, the same whoever is signed in', async () => {
    const refused = { to: redirect_uri, error: 'interaction_required', state: 'st', iss: ORIGIN };
    expect(back(await open({ prompt: 'none' }))).toMatchObject(refused);
    expect(back(await open({ prompt: 'none', claims: naming('alice') }))).toMatchObject(refused);
    expect(back(await open({ prompt: 'none login' })).error).toBe('invalid_request');
  });

  it('tells the site about a request it cannot read, and never sends anything to an address that is not the site\'s', async () => {
    expect(back(await open({ claims: '{' }))).toMatchObject({ to: redirect_uri, error: 'invalid_request', state: 'st' });
    for (const elsewhere of [{ redirect_uri: 'https://evil.example/' }, { client_id: 'nobody.example' }, { redirect_uri: 'nonsense' }]) {
      expect((await open({ ...elsewhere, prompt: 'none', claims: '{' })).origin).toBe(ORIGIN);
    }
  });

  it('publishes what it supports', async () => {
    expect((await call(env, 'GET', '/.well-known/openid-configuration')).body).toMatchObject({ claims_parameter_supported: true, prompt_values_supported: ['none', 'consent', 'select_account'] });
  });
});

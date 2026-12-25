// A site can name the one account a sign-in must be (OpenID Connect `claims`, `id_token_hint`), and
// ask for an answer without a screen (`prompt=none`) (todo/right_account.md ^ra-site).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { testEnv, call, worker, setFunds, newDevice, ORIGIN } from '../test-utils/env.js';
import { asDevice, clerkFreeEnv, signUp } from '../test-utils/signup.js';
import { rpc } from './utils/rpc.js';
import { MINUTE } from './utils/time.js';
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
    expect((await call(env, 'GET', '/.well-known/openid-configuration')).body).toMatchObject({ claims_parameter_supported: true, prompt_values_supported: ['none', 'login', 'consent', 'select_account'] });
  });
});

// ^ra-prompt-login: prompt=login has the person confirm it is them.
describe('a site that asks the person to confirm', () => {
  const session = age => `Bearer ${btoa(JSON.stringify({ sub: 'user_g', sid: 'sess_g', fva: [age, -1] }))}`;
  const post = (params, age) => call(env, 'POST', '/oauth/authorize', { headers: { Authorization: session(age) }, body: { ...base, approve: true, ...params } });
  const claimsOf = async made => {
    const code = new URL(made.body.redirect).searchParams.get('code');
    const { body } = await call(env, 'POST', '/oauth/token', { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri, client_id: 'cronly.org', code_verifier: verifier }).toString() });
    expect(body, JSON.stringify(body)).toHaveProperty('id_token');
    return decodeJws(body.id_token).payload;
  };
  beforeEach(async () => {
    env = await testEnv({ ENVIRONMENT: 'production', CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async token => JSON.parse(atob(token)) });
    await rpc(env.ACCOUNTS, 'operator', 'init', { account: 'operator' });
    await setFunds(env, 'operator', 1_000_000);
    await call(env, 'POST', '/api/v1/account', { headers: { Authorization: session(3) } });
  });

  it('gets no code from an old sign-in, and is told when a recent one was', async () => {
    expect((await post({ prompt: 'login' }, 30)).body.code).toBe('reverification_required');
    const now = Math.floor(Date.now() / 1000);
    const { dba_confirmed_at: at, auth_time } = await claimsOf(await post({ prompt: 'login consent' }, 3));
    expect(at).toBeGreaterThanOrEqual(now - 181); expect(at).toBeLessThanOrEqual(auth_time - 179);
  });

  it('sees that the person confirmed only when it asked: a request without prompt has no claim', async () => {
    expect(await claimsOf(await post({}, 30))).not.toHaveProperty('dba_confirmed_at');
    expect(await claimsOf(await post({ prompt: 'select_account' }, 3))).not.toHaveProperty('dba_confirmed_at');
  });

  it('is answered login_required when they go back unconfirmed, and access_denied when they declined', async () => {
    const back = async (params, age) => new URL((await post({ ...params, approve: false }, age)).body.redirect).searchParams.get('error');
    expect(await back({ prompt: 'login' }, 30)).toBe('login_required');
    expect(await back({ prompt: 'login' }, 3)).toBe('access_denied');
    expect(await back({}, 30)).toBe('access_denied');
  });

  it('counts a device confirmed by paying ten minutes ago, and not one after that', async () => {
    const made = await clerkFreeEnv(); env = made.env;
    const laptop = await newDevice();
    const { credential } = await signUp(env, made.tally, laptop);
    const ask = () => asDevice(env, laptop, credential)('POST', '/oauth/authorize', { body: { ...base, approve: true, prompt: 'login' } });
    const start = Date.now();
    expect((await ask()).body.redirect).toContain('code=dbac_');
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => start + 11 * MINUTE);
    try { expect((await ask()).body.code).toBe('reverification_required'); } finally { clock.mockRestore(); }
  });

  it('is refused at once by a site that signs devices in, and passed on to the page by any other', async () => {
    env = await testEnv();
    expect(back(await open({ prompt: 'login' }))).toMatchObject({ to: `${ORIGIN}/authorize.html`, prompt: 'login' });
    const audience = await rpc(env.REGISTRY, 'global', 'get', { name: 'cronly.org' });
    await env.REGISTRY.get('global').storage.put('aud:cronly.org', { ...audience, sign_in_subject: 'device' });
    expect(back(await open({ prompt: 'login' }))).toMatchObject({ to: redirect_uri, error: 'login_required', state: 'st' });
  });
});

// @vitest-environment jsdom
// The Link buttons of the Account page (^link-buttons), against the real Worker: each server offers only the ones that
// work there, and a sign-in made to link its account does that and nothing else.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appears, closePage, fakeDevice, named, openPage, press, shown } from '../../test-utils/page.js';
import { call, enroll, newDevice, setFunds, testEnv } from '../../test-utils/env.js';
import { clerkToken as token, signedInAs as as } from '../../test-utils/clerk.js';

const verification = { status: 'verified' };
const USERS = {
  user_ann: [{ provider: 'oauth_google', provider_user_id: '1090', email_address: 'ann@example.com', verification }],
  user_hub: [{ provider: 'oauth_github', provider_user_id: '583231', username: 'octocat', verification }],
  user_bob: [{ provider: 'oauth_google', provider_user_id: '2000', email_address: 'bob@example.com', verification }]
};

let env; let config;
beforeEach(async () => {
  env = Object.assign(await testEnv(), {
    CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async given => JSON.parse(atob(given)),
    CLERK_FETCH: async url => { const sub = url.split('/users/')[1].split('/')[0]; return Response.json({ external_accounts: USERS[sub], email_addresses: USERS[sub].map(a => ({ email_address: a.email_address, verification })) }); }
  });
  await call(env, 'POST', '/api/v1/account', as('user_ann'));
  await setFunds(env, 'user_ann', 5_000_000);
  config = { local: false, clerk_publishable_key: 'pk_test' };
});
afterEach(closePage);

/** Clerk's object: `picks` is who the person chooses in its window, or null when it takes the page away. */
function clerkOf(user, picks) {
  const listeners = new Set(); const person = id => id && { id, externalAccounts: USERS[id].map(a => ({ provider: a.provider, username: a.username })) };
  const tell = () => { for (const f of [...listeners]) f({ user: clerk.user }); };
  const clerk = {
    user: person(user), session: { getToken: async () => token(clerk.user.id) },
    addListener(f) { listeners.add(f); f({ user: clerk.user }); return () => listeners.delete(f); },
    signOut: vi.fn(async () => { clerk.user = null; tell(); }),
    arrive(id) { clerk.user = person(id); tell(); },
    openSignIn: vi.fn(() => { if (picks) clerk.arrive(picks); })
  };
  return clerk;
}

/** Ann's browser as a device of her account, which has just confirmed it is her. */
async function deviceOfAnn() {
  const key = await newDevice();
  const { approve } = await enroll(env, as('user_ann').auth, key, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], name: 'Laptop' });
  let nonce;
  const does = {
    headers: async (method, url) => key.headers(method, new URL(url, location.origin).pathname, approve.body.credential, nonce),
    nonceChallenge: async (_url, response) => { const said = await response.clone().json().catch(() => null); if (said?.code !== 'use_dpop_nonce') return false; nonce = said.dpop_nonce; return true; }
  };
  const device = fakeDevice({ payload: { acct: 'user_ann', aud: ['devicebasedauth.org'], device: { name: 'Laptop' } }, actions: ['dba:session'], ...does });
  const path = '/api/v1/session/reverify';
  const confirm = async () => (await call(env, 'POST', path, { headers: await does.headers('POST', path), body: { session_token: token('user_ann') } })).body;
  let said = await confirm();
  if (said.code === 'use_dpop_nonce') { nonce = said.dpop_nonce; said = await confirm(); }
  expect(said.error, JSON.stringify(said)).toBeUndefined();
  return device;
}

async function account({ clerk, device, note, at = '/app.html#account' }) {
  const page = openPage({
    at, clerk, devices: device ? { 'dashboard:user_ann': device } : {},
    answers: { 'GET /api/public/config': { ...(await call(env, 'GET', '/api/public/config')).body, ...config } },
    worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); }
  });
  vi.stubGlobal('Clerk', Object.assign(clerk, { load: async () => {} }));
  for (const [key, value] of Object.entries(note ?? {})) sessionStorage.setItem(key, value);
  await import('./app.js');
  await appears('#linked-accounts');
  return page;
}
const buttons = () => [...document.querySelectorAll('#linked-accounts button')].map(b => b.textContent).filter(text => text.startsWith('Link '));
const says = async text => vi.waitFor(() => expect(shown('#flash').textContent + shown('#linked-accounts').textContent).toContain(text));
const linked = async () => (await call(env, 'GET', '/api/v1/identities', as('user_ann'))).body.items.map(i => `${i.provider} ${i.subject}`);
const signIns = async () => (await call(env, 'GET', '/api/v1/account/clerk-link', as('user_ann'))).body.items.map(i => i.id);

describe('the Link buttons', () => {
  it('are those this server can link, and it names the others', async () => {
    await account({ clerk: clerkOf('user_ann') });
    expect(buttons()).toEqual(['Link Google', 'Link GitHub']);
    expect(shown('#cannot-link').textContent).toBe('This site cannot link Claude, ChatGPT, or Microsoft accounts yet.');
  });

  it('link the Google account this browser is signed in with at once', async () => {
    const clerk = clerkOf('user_ann');
    await account({ clerk });
    press(named('Link Google'));
    await says('Linked Google ann@example.com.');
    expect(await linked()).toEqual(['google 1090']);
    expect(clerk.openSignIn).not.toHaveBeenCalled();
  });

  it('ask a browser signed in with Google to become a device before it links GitHub', async () => {
    const clerk = clerkOf('user_ann');
    await account({ clerk });
    press(named('Link GitHub'));
    await says('make this browser a device first');
    expect(clerk.openSignIn).not.toHaveBeenCalled();
  });

  it('link the GitHub account signed in with for it, and end that sign-in', async () => {
    const clerk = clerkOf(null, 'user_hub');
    await account({ clerk, device: await deviceOfAnn() });
    press(named('Link GitHub'));
    await says('Linked GitHub octocat.');
    expect(await linked()).toEqual(['github 583231']);
    expect(await signIns()).toEqual(['user_ann']);
    await vi.waitFor(() => expect(clerk.user).toBeNull());
  });

  it('link nothing when the sign-in is with another company', async () => {
    const clerk = clerkOf(null, 'user_bob');
    await account({ clerk, device: await deviceOfAnn() });
    press(named('Link GitHub'));
    await says('That sign-in is not with a GitHub account');
    expect(await linked()).toEqual([]);
    await vi.waitFor(() => expect(clerk.user).toBeNull());
  });

  it('get the sign-in, not a button pressed before whose window was closed', async () => {
    const clerk = clerkOf(null, null);
    await account({ clerk, device: await deviceOfAnn() });
    await appears('#clerk-link');
    press('#clerk-link');
    await vi.waitFor(() => expect(clerk.openSignIn).toHaveBeenCalledOnce());
    clerk.openSignIn.mockImplementation(() => clerk.arrive('user_hub'));
    press(named('Link GitHub'));
    await says('Linked GitHub octocat.');
    expect([await linked(), await signIns()]).toEqual([['github 583231'], ['user_ann']]);
  });

  it('finish when the sign-in took the page away and back, and forget an older trip', async () => {
    const device = await deviceOfAnn();
    // The person had begun to add a sign-in and left it: this one must not be added to the account.
    await account({ clerk: clerkOf(null), device, note: { 'dba-add-sign-in': String(Date.now()) } });
    press(named('Link GitHub'));
    await vi.waitFor(() => expect(sessionStorage.getItem('dba-link-github')).not.toBeNull());
    expect(sessionStorage.getItem('dba-add-sign-in')).toBeNull();
    const note = { 'dba-link-github': sessionStorage.getItem('dba-link-github') };
    await account({ clerk: clerkOf('user_hub'), device, note });
    await says('Linked GitHub octocat.');
    expect([await linked(), await signIns()]).toEqual([['github 583231'], ['user_ann']]);
    expect(sessionStorage.getItem('dba-link-github')).toBeNull();
  });
});

it('a return from the vendor’s own sign-in is announced, with the issuer passed on', async () => {
  const bodies = [];
  const state = 'S'.repeat(32);
  const clerk = clerkOf('user_ann');
  openPage({ at: `/app.html?code=abcd&state=${state}&iss=https%3A%2F%2Fidentity.anthropic.com%2Fusers`, clerk,
    answers: {
      'GET /api/public/config': { ...(await call(env, 'GET', '/api/public/config')).body, ...config },
      'POST /api/v1/identities/link/finish': ({ body }) => { bodies.push(body); return { id: 'idl_1', provider: 'anthropic', instance: 'claude.ai', subject: 'u1', display: { email: 'ann@example.com' }, created: true }; }
    },
    worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); } });
  vi.stubGlobal('Clerk', Object.assign(clerk, { load: async () => {} }));
  sessionStorage.setItem('dba-identity-link', state);
  await import('./app.js');
  await vi.waitFor(() => expect(shown('#flash').textContent).toBe('Linked Claude ann@example.com.'));
  expect(bodies).toEqual([{ state, code: 'abcd', iss: 'https://identity.anthropic.com/users' }]);
});

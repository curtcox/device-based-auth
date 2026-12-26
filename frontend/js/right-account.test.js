// @vitest-environment jsdom
// Every way in, with the wrong account (todo/right_account.md `^ra-tests`): the site's own pages against
// the real Worker. Each way ends as the account expected or as none, and none leaves nothing in
// any other account's store. Ways in without a page of ours are tested where they are: the CLI
// and SDK in enroll-account.test.js beside each, pairing in src/pairing.test.js.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, named, openPage, press } from '../../test-utils/page.js';
import { call, enroll, newDevice, setFunds, testEnv } from '../../test-utils/env.js';

const NEEDED = 'user_needed', OTHER = 'user_other', NEW = 'user_new';
const SITE = 'cronly.org', BACK = 'https://cronly.org/auth/dba/callback';

/** Stand-in Clerk session tokens: the test verifier reads base64 JSON claims. */
const token = sub => btoa(JSON.stringify({ sub, sid: `sess_${sub}`, fva: [1, -1] }));
const as = sub => ({ auth: `Bearer ${token(sub)}` });

let env, otherDevice;
beforeEach(async () => {
  env = Object.assign(await testEnv(), {
    CLERK_SECRET_KEY: 'sk_test', CLERK_VERIFY_TOKEN: async given => JSON.parse(atob(given)),
    CLERK_FETCH: async url => Response.json({ id: url.split('/').at(-1), email_addresses: [], public_metadata: {} })
  });
  for (const account of [NEEDED, OTHER]) {
    const opened = await call(env, 'POST', '/api/v1/account', as(account));
    expect(opened.body, JSON.stringify(opened.body)).toMatchObject({ account, opened: true });
    await setFunds(env, account, 5_000_000);
  }
  const key = await newDevice();
  const { approve } = await enroll(env, as(OTHER).auth, key, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }], name: 'Laptop' });
  otherDevice = { key, ...approve.body };
});
afterEach(closePage);

/** Everything an account's object has stored; nothing for one that was never opened. */
const stored = account => JSON.stringify([...env.ACCOUNTS.objects.get(account)?.storage.rows ?? []]);
const credentials = async account => (await call(env, 'GET', '/api/v1/credentials', as(account))).body.items;

/** A Google or GitHub sign-in window in which the person picks whoever `clerk.picks` says. */
function clerkOf(user) {
  const listeners = []; const person = id => id && { id, externalAccounts: [{ provider: 'oauth_github', username: id }] };
  const tell = () => { for (const f of [...listeners]) f({ user: clerk.user }); };
  const clerk = {
    user: person(user), picks: null, session: { getToken: async () => token(clerk.user.id) },
    addListener(f) { listeners.push(f); f({ user: clerk.user }); return () => { listeners.splice(listeners.indexOf(f), 1); }; },
    signOut: vi.fn(async () => { clerk.user = null; tell(); }), openSignIn() { clerk.user = person(clerk.picks); tell(); }
  };
  return clerk;
}

/** The other account's device as the SDK holds it, with proofs the Worker accepts. */
function deviceOfOther() {
  let nonce;
  return fakeDevice({
    payload: { acct: OTHER, aud: ['devicebasedauth.org'], device: { name: 'Laptop' } }, actions: ['dba:session'],
    headers: async (method, url) => otherDevice.key.headers(method, new URL(url, location.origin).pathname, otherDevice.credential, nonce),
    nonceChallenge: async (_url, response) => { const said = await response.clone().json().catch(() => null); if (said?.code !== 'use_dpop_nonce') return false; nonce = said.dpop_nonce; return true; }
  });
}

/** How the browser is signed in when the page opens. */
const STARTS = {
  'signed out': () => ({}),
  'signed in to another account with Google or GitHub': () => ({ clerk: OTHER }),
  'a device of another account': () => ({ device: deviceOfOther() }),
  'signed in with a Google or GitHub sign-in that has no account': () => ({ clerk: NEW }),
  'a device of another account, with a sign-in that has no account': () => ({ device: deviceOfOther(), clerk: NEW })
};

const shown = selector => document.querySelector(selector);
const usable = selector => !!shown(selector) && !shown(selector).closest('[hidden]') && !shown(selector).disabled;
const request = async more => (await call(env, 'POST', '/api/v1/enrollments', { body: { request: await (await newDevice()).enrollRequest({ aud: ['hashbin.org'], grants: [{ actions: ['hashbin:content:write'] }], device: { name: 'Build box', kind: 'server' }, ...more }) } })).body.request;
const approval = {
  script: () => import('./approve.js'), done: '#approve-button',
  finish: async () => {
    press('#approve-button');
    await vi.waitFor(() => expect(shown('#main').textContent).toContain('Approved — the device will pick up its credential'));
    expect((await credentials(NEEDED)).map(one => one.device_name ?? one.device?.name)).toEqual(['Build box']);
  }
};
const signIn = {
  script: () => import('./authorize.js'), done: '#allow',
  finish: async page => {
    press('#allow');
    await vi.waitFor(() => expect(page.address.assign).toHaveBeenCalled());
    const code = new URL(page.address.assign.mock.calls[0][0]).searchParams.get('code');
    expect(code).toMatch(/^dbac_/);
    expect(stored(NEEDED)).toContain(SITE);
  }
};
const dashboard = {
  script: () => import('./app.js'), done: '#app-layout',
  finish: async () => { await vi.waitFor(() => expect(shown('#strip-account').textContent).toBe(NEEDED)); }
};
const consent = more => `/authorize.html?${new URLSearchParams({ client_id: SITE, redirect_uri: BACK, response_type: 'code', scope: 'openid', state: 's', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM', code_challenge_method: 'S256', ...more })}`;

/** Each way in, naming the account, or leaving it to what this tab remembers. */
const WAYS = [
  ['an approval link', 'named', approval, async () => `/approve.html#${await request({ requested_account: NEEDED })}`],
  ['an approval link', 'remembered', approval, async () => `/approve.html#${await request({})}`],
  ['a request for a site that accepts only its owner', 'named', approval, async () => {
    const made = await call(env, 'POST', '/api/v1/audiences', { ...as(NEEDED), body: { name: 'mine.localhost', namespace: 'mine', catalog: [{ action: 'mine:read', description: 'Read things.' }], grantable_by: 'owner' } });
    expect(made.status, JSON.stringify(made.body)).toBeLessThan(300);
    return `/approve.html#${await request({ aud: ['mine.localhost'], grants: [{ actions: ['mine:read'] }] })}`;
  }],
  ['a site’s sign-in', 'named', signIn, async () => consent({ sub: NEEDED })],
  ['a site’s sign-in', 'remembered', signIn, async () => consent()],
  ['a dashboard link', 'named', dashboard, async () => `/app.html#approvals&account=${NEEDED}`],
  ['the dashboard', 'remembered', dashboard, async () => '/app.html']
];

describe.each(WAYS)('%s, the account %s', (_way, how, { script, done, finish }, where) => {
  it.each(Object.keys(STARTS))('from a browser that is %s: no other account gets in, and the right one does', async start => {
    const at = await where();
    const { device, clerk: user } = STARTS[start]();
    const before = { other: stored(OTHER), needed: stored(NEEDED) };
    // Both have something stored, so that comparing them can fail.
    for (const now of Object.values(before)) expect(now.length).toBeGreaterThan(100);
    const untouched = () => { expect(stored(OTHER)).toBe(before.other); expect(stored(NEW)).toBe('[]'); };
    const clerk = clerkOf(user);
    const page = openPage({
      at, clerk, devices: device ? { [`dashboard:${OTHER}`]: device } : {},
      answers: { 'GET /api/public/config': { ...(await call(env, 'GET', '/api/public/config')).body, local: false, clerk_publishable_key: 'pk_test' } },
      worker: async (method, path, sent) => { const { status, body } = await call(env, method, path, sent); return Response.json(body, { status }); }
    });
    vi.stubGlobal('Clerk', Object.assign(clerk, { load: async () => {} }));
    if (how === 'remembered') sessionStorage.setItem('dba-tab-account', NEEDED);
    await script();

    /** The page asks for a sign-in, does nothing for anyone, and the server has nothing new of the others. */
    const asks = async () => {
      await vi.waitFor(() => expect(usable('.sign-in button')).toBe(true));
      expect(usable(done)).toBe(false);
      untouched();
    };
    const google = async who => { clerk.picks = who; await vi.waitFor(() => named('Sign in with Google or GitHub')); press(named('Sign in with Google or GitHub')); };

    await asks();
    expect(stored(NEEDED)).toBe(before.needed);
    for (const wrong of [OTHER, NEW]) {
      await google(wrong);
      await vi.waitFor(() => expect(shown('#main').textContent).toMatch(/That is a different account|no account/));
      await vi.waitFor(() => expect(clerk.user).toBeNull());
      await asks();
      expect(stored(NEEDED)).toBe(before.needed);
    }
    await google(NEEDED);
    await vi.waitFor(() => expect(usable(done)).toBe(true));
    await finish(page);
    untouched();
    expect(sessionStorage.getItem('dba-tab-account')).toBe(NEEDED);
    // The browser is still the other account's device.
    if (device) { expect(device.revoke).not.toHaveBeenCalled(); expect(device.credential).not.toBeNull(); }
    expect((await credentials(OTHER)).map(one => one.state)).toEqual(['active']);
  });
});

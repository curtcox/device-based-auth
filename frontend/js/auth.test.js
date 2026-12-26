// @vitest-environment jsdom
// Who this browser is signed in as, and what each way of signing in, moving and signing out touches.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, openPage } from '../../test-utils/page.js';

afterEach(closePage);

const AUDIENCE = 'devicebasedauth.org';
const LOCAL = { audience: AUDIENCE, local: true };
const LIVE = { audience: AUDIENCE, clerk_publishable_key: 'pk_test' };
const held = (does = {}) => fakeDevice({ payload: { aud: [AUDIENCE], device: { name: 'Laptop' } }, actions: ['dba:session'], ...does });
const ann = { id: 'user_ann', primaryEmailAddress: { emailAddress: 'ann@example.com' }, externalAccounts: [{ provider: 'oauth_github', username: 'ann' }] };

/** Clerk with somebody signed in, or nobody. `arrive` signs a person in, as its window would. */
function fakeClerk(user = null) {
  const listeners = new Set();
  const say = () => { for (const listener of [...listeners]) listener({ user: clerk.user }); };
  const clerk = {
    user, session: { getToken: vi.fn(async () => 'session-token') },
    signOut: vi.fn(async () => { clerk.user = null; say(); }), openSignIn: vi.fn(),
    addListener: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    arrive: person => { clerk.user = person; say(); }
  };
  return clerk;
}

async function start({ config = LOCAL, devices, clerk, local, at } = {}) {
  const page = openPage({ at, devices, clerk, answers: { 'GET /api/public/config': config } });
  // The page holds the object Clerk's script made, not the test's copy of it.
  if (clerk) vi.stubGlobal('Clerk', Object.assign(clerk, { load: async () => {} }));
  if (local) localStorage.setItem('dba-local-user', local);
  const auth = await import('./auth.js');
  return { ...page, auth, mode: (await auth.initAuth()).mode };
}
const headersFor = auth => auth.authHeaders('GET', `https://${AUDIENCE}/api/v1/whoami`);

describe('how this browser is signed in', () => {
  it('uses its own device before any other sign-in', async () => {
    const clerk = fakeClerk(ann);
    const { auth, mode } = await start({ config: LIVE, devices: { dashboard: held() }, clerk });
    expect(mode).toBe('device');
    expect(auth.signedInLabel()).toBe('This browser (Laptop)');
    expect(await headersFor(auth)).toMatchObject({ Authorization: 'DPoP held' });
    expect(clerk.session.getToken).not.toHaveBeenCalled();
  });

  it.each([
    ['is for another site', { payload: { aud: ['hashbin.org'] }, actions: ['dba:session'] }],
    ['may not open the dashboard', { payload: { aud: [AUDIENCE] }, actions: ['credentials:read'] }],
    ['cannot be read', { payload: { aud: [AUDIENCE] }, actions: ['dba:session'], ready: async () => { throw new Error('IndexedDB is blocked'); } }]
  ])('does not use a credential that %s', async (_why, device) => {
    const { auth, mode } = await start({ devices: { dashboard: fakeDevice(device) } });
    expect(mode).toBeNull();
    expect(await headersFor(auth)).toEqual({});
  });

  it('uses a Google or GitHub sign-in, and says which', async () => {
    const { auth, mode } = await start({ config: LIVE, clerk: fakeClerk(ann) });
    expect(mode).toBe('clerk');
    expect(auth.signedInHow()).toEqual({ provider: 'GitHub, @ann' });
    expect(await headersFor(auth)).toEqual({ Authorization: 'Bearer session-token' });
  });

  it('takes a local account name only from a local server', async () => {
    const { mode } = await start({ config: { audience: AUDIENCE }, local: 'dev' });
    expect(mode).toBeNull();
    expect((await start({ local: 'dev' })).mode).toBe('local');
  });

  it('keeps one local session until signing in again', async () => {
    const { auth } = await start({ local: 'dev' });
    const { Authorization } = await headersFor(auth);
    expect(Authorization).toMatch(/^LocalDev dev [0-9a-z]{16}$/);
    expect(await headersFor(auth)).toEqual({ Authorization, 'DBA-Account': 'dev' });
    await auth.signOut();
    auth.setLocalUser('dev');
    expect((await headersFor(auth)).Authorization).not.toBe(Authorization);
  });

  it('refuses a local name that could write another header', async () => {
    const { auth } = await start();
    for (const name of ['', 'a b', 'a\r\nX: y', 'é', 'x'.repeat(129)]) expect(() => auth.setLocalUser(name)).toThrow('Use 1–128 letters');
    expect(auth.authMode()).toBeNull();
  });

  it('names the account a page is for on signed-in requests only', async () => {
    const { auth } = await start();
    auth.expectAccount('acct_a');
    expect(await headersFor(auth)).toEqual({});
    auth.setLocalUser('dev');
    expect(await headersFor(auth)).toMatchObject({ 'DBA-Account': 'acct_a' });
    auth.expectAccount(null);
    expect(await headersFor(auth)).not.toHaveProperty('DBA-Account');
  });
});

describe('several accounts in one browser', () => {
  const as = (acct, does) => held({ payload: { acct, aud: [AUDIENCE], device: { name: acct } }, ...does });
  const both = () => ({ dashboard: as('acct_a'), 'dashboard:acct_b': as('acct_b') });
  const used = (...accounts) => localStorage.setItem('dba-accounts-here', JSON.stringify(accounts));
  /** A page of a tab with `tab` as its account, in a browser with these notes. */
  async function open({ tab, provider, notes = [], site, ...more }) {
    const page = openPage({ devices: more.devices, clerk: more.clerk, answers: { 'GET /api/public/config': more.config ?? LIVE } });
    if (more.clerk) vi.stubGlobal('Clerk', Object.assign(more.clerk, { load: vi.fn(async () => {}) }));
    if (tab !== undefined) sessionStorage.setItem('dba-tab-account', tab);
    if (provider) localStorage.setItem('dba-provider-account', JSON.stringify({ account: provider, name: 'GitHub, @ann' }));
    used(...notes);
    const auth = await import('./auth.js');
    return { ...page, auth, mode: (await auth.initAuth({ site })).mode };
  }

  it('acts as the account this tab used, whatever was used last', async () => {
    const { auth } = await open({ devices: both(), tab: 'acct_a', notes: [{ account: 'acct_b', used: 9, sites: {} }] });
    expect(auth.actingAccount()).toBe('acct_a');
    expect(await headersFor(auth)).toMatchObject({ 'DBA-Account': 'acct_a' });
  });

  it('takes the one last used, at the site if it was used there, in a new tab', async () => {
    const notes = [{ account: 'acct_a', used: 1, sites: { 'cronly.org': 1 } }, { account: 'acct_b', used: 9, sites: {} }];
    expect((await open({ devices: both(), notes })).auth.actingAccount()).toBe('acct_b');
    expect((await open({ devices: both(), notes, site: 'cronly.org' })).auth.actingAccount()).toBe('acct_a');
    expect((await open({ devices: both(), notes: [] })).auth.actingAccount()).toBe('acct_a');
  });

  it.each([['whose account is no longer signed in here', 'acct_gone'], ['that left one', '']])('signs a tab %s in to none of the others', async (_which, tab) => {
    const { auth, mode } = await open({ devices: both(), tab });
    expect(mode).toBeNull();
    expect(await headersFor(auth)).toEqual({});
    expect(auth.signedInAccounts().map(one => [one.account, one.here])).toEqual([['acct_a', false], ['acct_b', false]]);
  });

  it('lists a Google or GitHub sign-in without loading Clerk, and uses it when chosen', async () => {
    const clerk = fakeClerk(ann);
    const { auth } = await open({ devices: { dashboard: as('acct_a') }, clerk, provider: 'acct_b', tab: 'acct_a' });
    expect(auth.signedInAccounts()).toEqual([{ account: 'acct_a', device: true, name: 'acct_a', here: true }, { account: 'acct_b', device: false, name: 'GitHub, @ann', here: false }]);
    expect(clerk.load).not.toHaveBeenCalled();
    expect(await auth.switchTo('acct_b')).toBe(true);
    expect(await headersFor(auth)).toEqual({ Authorization: 'Bearer session-token', 'DBA-Account': 'acct_b' });
    expect(sessionStorage.getItem('dba-tab-account')).toBe('acct_b');
  });

  it('does not switch to a sign-in that has ended', async () => {
    const { auth } = await open({ devices: { dashboard: as('acct_a') }, clerk: fakeClerk(), provider: 'acct_b', tab: 'acct_a' });
    expect(await auth.switchTo('acct_b')).toBe(false);
    expect(auth.actingAccount()).toBe('acct_a');
    expect(auth.signedInAccounts()).toHaveLength(1);
  });

  it('signs out of the account asked for and leaves the others', async () => {
    const devices = both(); const { dashboard: a, 'dashboard:acct_b': b } = devices; const clerk = fakeClerk(ann);
    const { auth } = await open({ devices, clerk, provider: 'acct_c', tab: 'acct_a' });
    await auth.leaveAccount('acct_b');
    expect(b.revoke).toHaveBeenCalledOnce();
    expect(auth.actingAccount()).toBe('acct_a');
    await auth.leaveAccount('acct_c');
    expect(clerk.signOut).toHaveBeenCalledOnce();
    expect(a.revoke).not.toHaveBeenCalled();
    await auth.leaveAccount('acct_a');
    expect(auth.authMode()).toBeNull();
    expect(sessionStorage.getItem('dba-tab-account')).toBe('');
  });

  it('signs out of all of them at once', async () => {
    const devices = both(); const { dashboard: a, 'dashboard:acct_b': b } = devices; const clerk = fakeClerk(ann);
    const { auth, address } = await open({ devices, clerk, provider: 'acct_c', tab: 'acct_a' });
    await auth.signOutEverywhere();
    for (const device of [a, b]) expect(device.revoke).toHaveBeenCalledOnce();
    expect(clerk.user).toBeNull();
    expect(auth.signedInAccounts()).toEqual([]);
    expect(address.reload).toHaveBeenCalledOnce();
  });

  describe('adding one', () => {
    it('keeps the new credential in a slot of its own, beside the account that is here', async () => {
      const here = as('acct_a'); const added = fakeDevice();
      const { auth } = await open({ devices: { dashboard: here, 'dashboard:acct_new': added }, config: LOCAL, tab: 'acct_a' });
      localStorage.setItem('dba-local-user', 'dev');
      auth.expectAccount('acct_new');
      const slot = fakeDevice();
      await auth.adoptDevice(slot, 'new-credential');
      expect(slot.keep).toHaveBeenCalledWith('new-credential', 'acct_new');
      expect(added.save).toHaveBeenCalledOnce();
      expect(added.credential).toBe('new-credential');
      expect(slot.forget).toHaveBeenCalled();
      expect(here.revoke).not.toHaveBeenCalled();
      expect(here.forget).not.toHaveBeenCalled();
      expect(localStorage.getItem('dba-local-user')).toBe('dev');
      expect(auth.signedInAccounts().map(one => one.account)).toEqual(['acct_a', 'acct_new', 'dev']);
      expect(auth.actingAccount()).toBe('acct_new');
    });

    it('changes nothing when the credential is for another account than the page', async () => {
      const here = as('acct_a');
      const { auth } = await open({ devices: { dashboard: here }, tab: 'acct_a' });
      await expect(auth.adoptDevice(fakeDevice({ keep: async () => { throw new Error('another account'); } }), 'c')).rejects.toThrow('another account');
      expect(here.revoke).not.toHaveBeenCalled();
      expect(auth.currentDevice()).toBe(here);
    });

    it.each([['revoked', {}], ['forgotten, when it cannot be revoked', { revoke: async () => { throw new Error('offline'); } }]])('replaces a device of the same account, whose old key is %s', async (_how, does) => {
      const old = as('acct_new', does);
      const { auth } = await open({ devices: { dashboard: old }, tab: 'acct_new' });
      await auth.adoptDevice(fakeDevice(), 'c');
      expect(old.credential).toBeNull();
      expect(auth.signedInAccounts()).toHaveLength(1);
      expect(auth.currentDevice().credential).toBe('c');
    });

    it('asks for a device of the account this tab is in, and of no other', async () => {
      const enroll = vi.fn(async function () { slot.state = { credential: 'c', payload: { acct: 'dev' }, actions: [] }; });
      const slot = fakeDevice({ enroll });
      const { auth } = await open({ devices: { enrolling: slot, dashboard: as('acct_a') }, config: LOCAL, tab: 'dev' });
      auth.setLocalUser('dev'); auth.actAs('dev');
      await auth.enrollDashboardDevice('Laptop');
      expect(enroll.mock.calls[0][0]).toMatchObject({ account: 'dev', aud: [AUDIENCE] });
      expect(auth.signedInAccounts().map(one => one.account)).toEqual(['acct_a', 'dev']);
    });
  });
});

describe('signing out', () => {
  it('revokes a device, and forgets its key when that fails', async () => {
    const works = held();
    const first = await start({ devices: { dashboard: works } });
    await first.auth.signOut();
    expect(works.revoke).toHaveBeenCalledOnce();
    expect(first.address.reload).toHaveBeenCalled();
    const fails = held({ revoke: async () => { throw new Error('offline'); } });
    const second = await start({ devices: { dashboard: fails } });
    await second.auth.signOut();
    expect(fails.forget).toHaveBeenCalledOnce();
    expect(second.auth.authMode()).toBeNull();
  });

  it('drops a sign-in just made without touching a device or the page', async () => {
    const clerk = fakeClerk(ann);
    const { auth, address } = await start({ config: LIVE, clerk });
    await auth.dropSignIn();
    expect(clerk.signOut).toHaveBeenCalledOnce();
    expect(auth.authMode()).toBeNull();
    expect(address.reload).not.toHaveBeenCalled();
    const dashboard = held();
    const other = await start({ devices: { dashboard } });
    await other.auth.dropSignIn();
    expect(dashboard.revoke).not.toHaveBeenCalled();
    expect(dashboard.forget).not.toHaveBeenCalled();
  });

  it('signs in again only where that proves something', async () => {
    const clerk = fakeClerk(ann);
    const { auth, address } = await start({ config: LIVE, clerk });
    expect(await auth.reauthenticate()).toBe(true);
    expect(clerk.signOut).toHaveBeenCalled();
    expect(address.reload).toHaveBeenCalled();
    const device = await start({ devices: { dashboard: held() } });
    expect(await device.auth.reauthenticate()).toBe(false);
    expect(device.address.reload).not.toHaveBeenCalled();
  });
});

describe('Google or GitHub on this page', () => {
  it('does not take the person who was here before for a new one, and ends that sign-in for the next', async () => {
    const clerk = fakeClerk(ann);
    const { auth } = await start({ config: LIVE, clerk });
    // Clerk tells a new listener at once who is signed in.
    const add = clerk.addListener; clerk.addListener = listener => { const stop = add(listener); listener({ user: clerk.user }); return stop; };
    const arrived = vi.fn();
    const openWindow = await auth.providerSignIn(arrived);
    clerk.arrive(ann);
    expect(arrived).not.toHaveBeenCalled();
    await openWindow();
    expect(clerk.signOut).toHaveBeenCalledBefore(clerk.openSignIn);
    clerk.arrive({ ...ann, id: 'user_bob' });
    expect(arrived).toHaveBeenCalledOnce();
  });

  it('hears each person once, and only the panel drawn last', async () => {
    const clerk = fakeClerk();
    const { auth } = await start({ config: LIVE, clerk });
    const old = vi.fn(); const now = vi.fn();
    await auth.providerSignIn(old);
    const openWindow = await auth.providerSignIn(now);
    await openWindow();
    expect(clerk.openSignIn).toHaveBeenCalledOnce();
    clerk.arrive(ann); clerk.arrive(ann);
    expect(old).not.toHaveBeenCalled();
    expect(now).toHaveBeenCalledOnce();
    expect(auth.authMode()).toBe('clerk');
    clerk.arrive(null); clerk.arrive(ann);
    expect(now).toHaveBeenCalledTimes(2);
  });

  it('proves it is you with a new sign-in, never the one already open', async () => {
    const clerk = fakeClerk(ann);
    const { auth } = await start({ config: LIVE, devices: { dashboard: held() }, clerk });
    const token = auth.clerkSignInToken({ fresh: true });
    await vi.waitFor(() => expect(clerk.openSignIn).toHaveBeenCalledOnce());
    expect(clerk.signOut).toHaveBeenCalledOnce();
    expect(clerk.session.getToken).not.toHaveBeenCalled();
    clerk.arrive(ann);
    await expect(token).resolves.toBe('session-token');
    await auth.endClerkSession();
    expect(clerk.user).toBeNull();
    expect(auth.authMode()).toBe('device');
  });

  it('finds the sign-in left open beside a device', async () => {
    const { auth } = await start({ config: LIVE, devices: { dashboard: held() }, clerk: fakeClerk(ann) });
    await expect(auth.leftOverSignIn()).resolves.toEqual({ id: 'user_ann', name: 'GitHub, @ann' });
    await expect((await start({ devices: { dashboard: held() } })).auth.leftOverSignIn()).resolves.toBeNull();
  });
});

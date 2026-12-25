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
    expect(await headersFor(auth)).toEqual({ Authorization });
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

describe('putting this browser on another account', () => {
  const slotWith = keep => fakeDevice({ keep });

  it('keeps the new credential first, then revokes the old one', async () => {
    const order = [];
    const dashboard = held({ revoke: async () => { order.push('revoke'); }, save: async () => { order.push('save'); } });
    const { auth } = await start({ devices: { dashboard }, local: 'dev' });
    auth.expectAccount('acct_b');
    const slot = slotWith(vi.fn(async () => { order.push('keep'); }));
    slot.state = { credential: 'new' };
    await auth.adoptDevice(slot, 'new-credential');
    expect(slot.keep).toHaveBeenCalledWith('new-credential', 'acct_b');
    expect(order).toEqual(['keep', 'revoke', 'save']);
    expect(dashboard.state).toEqual({ credential: 'new' });
    expect(slot.forget).toHaveBeenCalled();
    expect(auth.authMode()).toBe('device');
    expect(localStorage.getItem('dba-local-user')).toBeNull();
  });

  it('changes nothing when the credential is for another account than the page', async () => {
    const dashboard = held();
    const { auth } = await start({ devices: { dashboard } });
    await expect(auth.adoptDevice(slotWith(async () => { throw new Error('another account'); }), 'c')).rejects.toThrow('another account');
    expect(dashboard.revoke).not.toHaveBeenCalled();
    expect(dashboard.save).not.toHaveBeenCalled();
    expect(auth.currentDevice()).toBe(dashboard);
  });

  it('moves on when the old credential cannot be revoked', async () => {
    const dashboard = held({ revoke: async () => { throw new Error('offline'); } });
    const { auth } = await start({ devices: { dashboard } });
    await auth.adoptDevice(slotWith(async () => {}), 'c');
    expect(dashboard.forget).toHaveBeenCalled();
    expect(dashboard.save).toHaveBeenCalled();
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
  it('hears each person once, and only the panel drawn last', async () => {
    const clerk = fakeClerk();
    const { auth } = await start({ config: LIVE, clerk });
    const old = vi.fn(); const now = vi.fn();
    await auth.providerSignIn(old);
    const openWindow = await auth.providerSignIn(now);
    openWindow();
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

// @vitest-environment jsdom
// The sign-in panel, and holding a page to one account: nothing opens, and nothing is created, in another.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, openPage, press, refuse, type } from '../../test-utils/page.js';
import { DAY, MINUTE } from '../../src/utils/time.js';

afterEach(closePage);

const AUDIENCE = 'devicebasedauth.org';
const WHOAMI = 'GET /api/v1/whoami';
const held = (acct = 'device_account') => fakeDevice({ payload: { acct, aud: [AUDIENCE] }, actions: ['dba:session'] });
const mismatch = account => refuse(403, 'account_mismatch', { account });
/** A local server where each name opens the account of that name, and one page's account is compared as the server does. */
const compares = ({ headers }) => {
  const account = headers.DPoP ? 'device_account' : headers.Authorization?.split(' ')[1];
  if (!account) return refuse(401, 'unauthorized');
  return headers['DBA-Account'] && headers['DBA-Account'] !== account ? mismatch(account) : { account };
};
const BEGUN = 'dba-sign-in-started';
const begin = (account, { ago = 0, page = '/approve.html' } = {}) => sessionStorage.setItem(BEGUN, JSON.stringify({ at: Date.now() - ago, account, page }));

async function start({ device, devices, local, answers, begun, used, at = '/approve.html' } = {}) {
  const page = openPage({ at, devices: devices ?? (device ? { dashboard: device } : {}), answers: { 'GET /api/public/config': { audience: AUDIENCE, local: true }, [WHOAMI]: compares, ...answers } });
  if (local) localStorage.setItem('dba-local-user', local);
  if (begun) begin(...begun);
  if (used) localStorage.setItem('dba-accounts-here', JSON.stringify(used));
  const [auth, signIn] = await Promise.all([import('./auth.js'), import('./sign-in.js')]);
  await auth.initAuth();
  const main = document.querySelector('#main');
  return { ...page, auth, ...signIn, main, onSignedIn: vi.fn() };
}
const useName = name => { type('#local-sign-in input', name); press('#local-sign-in button'); };
const shown = selector => document.querySelector(selector);

describe('holdTo', () => {
  it('asks the server nothing when the page is for any account', async () => {
    const { holdTo, server } = await start({ local: 'ann' });
    await expect(holdTo(null)).resolves.toEqual({ mode: 'local', other: null });
    expect(server.sent(WHOAMI)).toEqual([]);
  });

  it('is signed in only to the account the page is for', async () => {
    const { holdTo, server } = await start({ local: 'ann' });
    await expect(holdTo('ann')).resolves.toEqual({ mode: 'local', other: null });
    expect(server.sent(WHOAMI)[0].headers['DBA-Account']).toBe('ann');
    // Signed in as somebody else already: said, and left as it is.
    await expect(holdTo('bob')).resolves.toEqual({ mode: null, other: 'ann' });
  });

  it('ends a sign-in begun here that came back as somebody else, and says so', async () => {
    const { holdTo, auth, renderSignIn, main, onSignedIn } = await start({ local: 'ann', begun: ['bob'] });
    await expect(holdTo('bob')).resolves.toEqual({ mode: null, other: null });
    expect(auth.authMode()).toBeNull();
    expect(sessionStorage.getItem(BEGUN)).toBeNull();
    await renderSignIn(main, { onSignedIn });
    expect(shown('#sign-in-refused').textContent).toMatch(/different account.*ann.*only for.*bob/);
  });

  it.each([['on another page', { page: '/authorize.html' }], ['too long ago', { ago: 16 * MINUTE }]])('leaves alone a sign-in begun %s', async (_when, how) => {
    const { holdTo, auth } = await start({ local: 'ann', begun: ['bob', how] });
    await expect(holdTo('bob')).resolves.toEqual({ mode: null, other: 'ann' });
    expect(auth.authMode()).toBe('local');
  });

  it('never revokes a device for being in another account', async () => {
    const device = held();
    const { holdTo } = await start({ device, begun: ['bob'] });
    await expect(holdTo('bob')).resolves.toEqual({ mode: null, other: 'device_account' });
    expect(device.revoke).not.toHaveBeenCalled();
    expect(device.forget).not.toHaveBeenCalled();
  });

  it('counts an ended sign-in as signed out, but does not hide a server that fails', async () => {
    const ended = await start({ local: 'ann', answers: { [WHOAMI]: refuse(401, 'unauthorized') } });
    await expect(ended.holdTo('ann')).resolves.toEqual({ mode: null, other: null });
    const failing = await start({ local: 'ann', answers: { [WHOAMI]: refuse(503, 'unavailable') } });
    await expect(failing.holdTo('ann')).rejects.toMatchObject({ status: 503 });
  });
});

describe('the sign-in panel', () => {
  it('lets the right account in, once', async () => {
    const { holdTo, renderSignIn, main, onSignedIn } = await start();
    await holdTo('bob');
    await renderSignIn(main, { onSignedIn });
    // A page for one account does not offer to make a new one.
    expect(shown('#sign-in-alternatives').textContent).not.toContain('New here?');
    useName('bob');
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(sessionStorage.getItem(BEGUN)).toBeNull();
  });

  it('signs the wrong account out again before the page opens', async () => {
    const { holdTo, renderSignIn, auth, main, onSignedIn } = await start();
    await holdTo('bob');
    await renderSignIn(main, { onSignedIn });
    useName('ann');
    await vi.waitFor(() => expect(shown('#sign-in-refused')?.textContent).toContain('ann'));
    expect(auth.authMode()).toBeNull();
    expect(onSignedIn).not.toHaveBeenCalled();
    useName('bob');
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
  });

  it('signs out when it cannot find out which account it is', async () => {
    const { holdTo, renderSignIn, auth, main, onSignedIn } = await start({ answers: { [WHOAMI]: refuse(503, 'unavailable') } });
    await holdTo('bob');
    await renderSignIn(main, { onSignedIn });
    useName('bob');
    await vi.waitFor(() => expect(main.textContent).toContain('Refused: unavailable'));
    await vi.waitFor(() => expect(auth.authMode()).toBeNull());
    expect(onSignedIn).not.toHaveBeenCalled();
  });

  it('expects the account used here before, until told otherwise', async () => {
    const { renderSignIn, auth, main, onSignedIn } = await start({ used: [{ account: 'ann', used: Date.now() - DAY, sites: {} }] });
    await renderSignIn(main, { onSignedIn });
    expect(auth.expectedAccount()).toBe('ann');
    useName('bob');
    await vi.waitFor(() => expect(shown('#sign-in-refused')).toBeTruthy());
    press('#use-another-account');
    await vi.waitFor(() => expect(shown('#remembered-account')).toBeNull());
    expect(auth.expectedAccount()).toBeNull();
    useName('bob');
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
  });

  it('does not expect the account the person just left', async () => {
    const { switchAccount, main, renderSignIn, auth, address, onSignedIn } = await start({ local: 'ann', used: [{ account: 'ann', used: Date.now(), sites: {} }] });
    const saved = vi.fn();
    main.replaceChildren(...switchAccount(saved));
    press('#sign-in-to-another');
    await vi.waitFor(() => expect(address.reload).toHaveBeenCalled());
    expect(saved).toHaveBeenCalledOnce();
    // Nobody was signed out.
    expect(localStorage.getItem('dba-local-user')).toBe('ann');
    await renderSignIn(main, { onSignedIn });
    expect(auth.expectedAccount()).toBeNull();
  });
});

describe('a sign-in with no account yet', () => {
  const unopened = opened => ({ headers }) => (opened.done ? { account: headers.Authorization.split(' ')[1] } : refuse(403, 'account_not_opened'));

  it('creates one only when the person says so', async () => {
    const opened = { done: false };
    const { holdTo, renderSignIn, main, onSignedIn, server } = await start({ local: 'ann', begun: ['ann'], answers: { [WHOAMI]: unopened(opened), 'POST /api/v1/account': () => { opened.done = true; return { account: 'ann' }; } } });
    await expect(holdTo('ann')).resolves.toEqual({ mode: null, other: null });
    await renderSignIn(main, { onSignedIn });
    expect(shown('#first-sign-in')).toBeTruthy();
    expect(server.sent('POST /api/v1/account')).toEqual([]);
    press('#open-account');
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(server.sent('POST /api/v1/account')).toHaveLength(1);
  });

  it('asks also when the person signs in with it from the panel', async () => {
    const { holdTo, renderSignIn, main, onSignedIn, server } = await start({ answers: { [WHOAMI]: unopened({}) } });
    await holdTo('ann');
    await renderSignIn(main, { onSignedIn });
    useName('ann');
    await vi.waitFor(() => expect(shown('#first-sign-in')).toBeTruthy());
    expect(onSignedIn).not.toHaveBeenCalled();
    expect(server.sent('POST /api/v1/account')).toEqual([]);
  });

  it('ends it, creating nothing, when the person has another', async () => {
    const { holdTo, renderSignIn, main, onSignedIn, auth, server } = await start({ local: 'ann', begun: ['ann'], answers: { [WHOAMI]: unopened({}) } });
    await holdTo('ann');
    await renderSignIn(main, { onSignedIn });
    press('#another-sign-in');
    await vi.waitFor(() => expect(shown('#local-sign-in')).toBeTruthy());
    expect(auth.authMode()).toBeNull();
    expect(server.sent('POST /api/v1/account')).toEqual([]);
  });
});

describe('a browser that is in another account', () => {
  it('approves as the named account when it is a device of that one too, and changes neither', async () => {
    const devices = { dashboard: held('acct_a'), 'dashboard:acct_b': held('acct_b') };
    const { holdTo, auth } = await start({ devices, answers: { [WHOAMI]: ({ headers }) => ({ account: headers['DBA-Account'] }) } });
    await expect(holdTo('acct_b')).resolves.toEqual({ mode: 'device', other: null });
    expect(auth.actingAccount()).toBe('acct_b');
    for (const device of Object.values(devices)) { expect(device.revoke).not.toHaveBeenCalled(); expect(device.forget).not.toHaveBeenCalled(); }
  });

  it('says who can do it, and that nobody is signed out by signing in here as well', async () => {
    const device = held();
    const { holdTo, renderSignIn, main, onSignedIn, auth } = await start({ device });
    const { other } = await holdTo('bob');
    await renderSignIn(main, { onSignedIn, other });
    expect(shown('#other-account-signed-in').textContent).toBe('Only account bob can approve it, and this browser is signed in to device_account. Sign in to the other one here as well: device_account stays signed in.');
    expect(main.textContent).not.toMatch(/private window|revoke/);
    useName('bob');
    await vi.waitFor(() => expect(onSignedIn).toHaveBeenCalledOnce());
    expect(auth.actingAccount()).toBe('bob');
    expect(auth.signedInAccounts().map(one => one.account)).toEqual(['device_account', 'bob']);
    expect(device.revoke).not.toHaveBeenCalled();
  });

  it('says so when a second sign-in would replace the first', async () => {
    const { holdTo, renderSignIn, main, onSignedIn } = await start({ local: 'ann' });
    const { other } = await holdTo('bob');
    await renderSignIn(main, { onSignedIn, other });
    expect(shown('.replaces-sign-in').textContent).toContain('it signs you out of ann here');
  });

  it('goes back to the account it had when the sign-in begun here was the wrong one', async () => {
    const { holdTo, auth } = await start({ device: held(), local: 'ann', begun: ['bob'] });
    await expect(holdTo('bob')).resolves.toEqual({ mode: null, other: 'device_account' });
    expect(auth.signedInAccounts().map(one => one.account)).toEqual(['device_account']);
  });

  it('finds the named account in a sign-in it had no note of', async () => {
    const { holdTo, auth } = await start({ device: held(), local: 'bob' });
    await expect(holdTo('bob')).resolves.toEqual({ mode: 'local', other: null });
    expect(auth.actingAccount()).toBe('bob');
  });

  it('offers the other accounts here, and signs out of just one after asking', async () => {
    const devices = { dashboard: held('acct_a'), 'dashboard:acct_b': held('acct_b') };
    const { switchAccount, main, address } = await start({ devices });
    main.replaceChildren(...switchAccount());
    const row = account => main.querySelector(`[data-account=${account}]`);
    expect(row('acct_a').textContent).toContain('used in this tab');
    expect(row('acct_a').querySelector('[aria-label]')).toBeNull();
    press(row('acct_b').querySelector('.danger'));
    expect(row('acct_b').textContent).toContain('Sign out of acct_b here? This revokes');
    const { 'dashboard:acct_b': second, dashboard: first } = devices;
    expect(second.revoke).not.toHaveBeenCalled();
    press(row('acct_b').querySelector('.danger'));
    await vi.waitFor(() => expect(address.reload).toHaveBeenCalled());
    expect(second.revoke).toHaveBeenCalledOnce();
    expect(first.revoke).not.toHaveBeenCalled();
    expect(sessionStorage.getItem('dba-tab-account')).toBe('acct_a');
  });

  it('uses another one in this tab only', async () => {
    const devices = { dashboard: held('acct_a'), 'dashboard:acct_b': held('acct_b') };
    const { switchAccount, main, address } = await start({ devices });
    main.replaceChildren(...switchAccount(undefined, { among: ['acct_b'] }));
    press('[aria-label="Use acct_b"]');
    await vi.waitFor(() => expect(address.reload).toHaveBeenCalled());
    expect(sessionStorage.getItem('dba-tab-account')).toBe('acct_b');
  });
});

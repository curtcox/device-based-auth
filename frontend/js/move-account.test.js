// @vitest-environment jsdom
// Leaving an account by pairing, and bringing its Google or GitHub sign-in: nobody is locked out unasked.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, openPage, press, refuse } from '../../test-utils/page.js';

afterEach(closePage);

const AUDIENCE = 'devicebasedauth.org';
const NONE = { sign_ins: 0, dashboard_devices: 0, recovery_codes: 0, recovery_gates: 0, verified_email: false };
const LINK = 'POST /api/v1/account/clerk-link';
const other_account = { account: 'acct_old', balance_microdollars: 2_000_000, devices: 1, keys: 0, sites: { count: 3, names: ['hashbin.org', 'cronly.org'] }, ways_in: { ...NONE, recovery_codes: 1 } };

async function start({ answers, signedIn = true } = {}) {
  const user = { id: 'user_ann', externalAccounts: [{ provider: 'oauth_google', emailAddress: 'ann@example.com' }] };
  let token = 0;
  const clerk = { user, session: { getToken: async () => `token-${++token}` }, addListener: () => () => {}, signOut: vi.fn(async () => { window.Clerk.user = null; }) };
  const page = openPage({ at: '/pair.html', clerk, devices: signedIn ? { dashboard: fakeDevice({ payload: { aud: [AUDIENCE], device: { name: 'Phone' } }, actions: ['dba:session'] }) } : {},
    answers: { 'GET /api/public/config': { audience: AUDIENCE, ...(signedIn ? { clerk_publishable_key: 'pk_test' } : {}) }, ...answers } });
  const [auth, move] = await Promise.all([import('./auth.js'), import('./move-account.js')]);
  await auth.initAuth();
  const box = document.querySelector('#main');
  return { ...page, ...move, box, signOut: clerk.signOut };
}

describe('leavingHere', () => {
  const account = (other_ways_in, more = {}) => ({ 'GET /api/v1/account': { account: 'acct_now', balance_microdollars: 1_500_000 }, 'GET /api/v1/account/recovery': { other_ways_in, ...more } });

  it('has nothing to say in a browser that is in no account', async () => {
    await expect((await start({ signedIn: false })).leavingHere()).resolves.toBeNull();
  });

  it('stops a browser that is the only way into its account', async () => {
    const { leavingHere } = await start({ answers: account(NONE) });
    const left = await leavingHere();
    expect(left.only).toBe(true);
    expect(left.said.textContent).toMatch(/lock you out of acct_now.*balance of \$1\.50.*Nothing was changed/);
  });

  it('lets it go when something else opens the account, or its owner accepted that nothing does', async () => {
    const { leavingHere } = await start({ answers: account({ ...NONE, recovery_codes: 2, verified_email: true }) });
    const left = await leavingHere();
    expect(left.only).toBe(false);
    expect(left.said.textContent).toContain('still opens with: 2 recovery codes, its verified email address.');
    const accepted = await start({ answers: account(NONE, { no_recovery_acknowledged_at: 1 }) });
    expect((await accepted.leavingHere()).only).toBe(false);
  });

  it('warns instead of guessing when it cannot read the account', async () => {
    const { leavingHere } = await start({ answers: { ...account(NONE), 'GET /api/v1/account/recovery': refuse(503, 'unavailable') } });
    const left = await leavingHere();
    expect(left.said.textContent).toContain('Make sure first that you can open it another way');
  });
});

describe('settleSignIn', () => {
  const LISTED = { 'GET /api/v1/account/clerk-link': { items: [] } };
  const CONFIRMED = { 'GET /api/v1/session/confirmation': { status: 'confirmed' } };
  const open = async answers => {
    const page = await start({ answers });
    const settled = page.settleSignIn(page.box);
    return { ...page, settled };
  };
  const appears = selector => vi.waitFor(() => expect(document.querySelector(selector)).toBeTruthy());

  it('asks nothing about a sign-in that opens this account already, and ends it', async () => {
    const { settled, signOut } = await open({ 'GET /api/v1/account/clerk-link': { items: [{ id: 'user_ann' }] } });
    await expect(settled).resolves.toBeNull();
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('links it when asked, and names it', async () => {
    const { settled, server } = await open({ ...LISTED, ...CONFIRMED, [LINK]: {} });
    await appears('#bring-sign-in');
    expect(server.sent(LINK)).toEqual([]);
    press('#bring-sign-in');
    await expect(settled).resolves.toBe('Google, ann@example.com');
    expect(server.sent(LINK).map(call => call.body)).toEqual([{ session_token: 'token-1' }]);
  });

  it('leaves it alone when not wanted', async () => {
    const { settled, server, signOut } = await open(LISTED);
    await appears('#skip-sign-in');
    press('#skip-sign-in');
    await expect(settled).resolves.toBeNull();
    expect(server.sent(LINK)).toEqual([]);
    expect(signOut).toHaveBeenCalledOnce();
  });

  it('takes it from another account only after showing what stays there', async () => {
    const { settled, server, text } = await open({ ...LISTED, ...CONFIRMED, [LINK]: ({ body }) => (body.leave ? {} : refuse(409, 'clerk_user_has_account', { other_account })) });
    await appears('#bring-sign-in');
    press('#bring-sign-in');
    await appears('#move-sign-in');
    expect(text()).toMatch(/acct_old.*balance of \$2\.00 .*1 device, 0 API keys and 3 sites \(hashbin\.org, cronly\.org, and 1 more\).*opens with: 1 recovery code\./);
    press('#move-sign-in');
    await expect(settled).resolves.toBe('Google, ann@example.com');
    // A session token lasts a minute, so the second request brings a newer one.
    expect(server.sent(LINK).map(call => call.body)).toEqual([{ session_token: 'token-1' }, { session_token: 'token-2', leave: true }]);
  });

  it('does not take the only way into another account', async () => {
    const { settled, text } = await open({ ...LISTED, ...CONFIRMED, [LINK]: refuse(409, 'other_account_needs_way_in', { other_account: { ...other_account, ways_in: NONE } }) });
    await appears('#bring-sign-in');
    press('#bring-sign-in');
    await appears('#way-in-first');
    expect(text()).toContain('Without this sign-in nothing opens it.');
    press('#sign-in-go-on');
    await expect(settled).resolves.toBeNull();
  });

  it('sends the person to the Account page when a passkey here cannot confirm them', async () => {
    const { settled, server } = await open({ ...LISTED, 'GET /api/v1/session/confirmation': { status: 'other_browser', gates: [] } });
    await appears('#bring-sign-in');
    press('#bring-sign-in');
    await appears('#sign-in-later');
    expect(server.sent(LINK)).toEqual([]);
    press('#sign-in-go-on');
    await expect(settled).resolves.toBeNull();
  });
});

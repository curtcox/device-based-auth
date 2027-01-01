// @vitest-environment jsdom
// Two devices that are both signed in: what each page says of the two accounts, and that nothing changes until a choice is made.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { appears, closePage, fakeDevice, named, openPage, press, refuse, shown, type } from '../../test-utils/page.js';

afterEach(closePage);

const AUDIENCE = 'devicebasedauth.org';
const at = path => `POST /api/v1/pairings${path}`;
const CODE = 'K7QM-2X9D';
const MINE = 'acct_mine';
const NONE = { sign_ins: 0, dashboard_devices: 0, recovery_codes: 0, recovery_gates: 0, verified_email: false };
const OTHER = { status: 'compared', comparison: 'cmp_1', by: 'Mac (Chrome)', account_ending: 'zz99', same_account: false };
const holds = (account, name) => fakeDevice({ payload: { acct: account, aud: [AUDIENCE], device: { name } }, actions: ['dba:session'] });

/** The pairing page of a phone that is signed in to MINE; `also`: a second account it is in. */
async function start(hash, { answers, waysIn = { ...NONE, recovery_codes: 3 }, also } = {}) {
  const dashboard = holds(MINE, 'Phone');
  const pairing = fakeDevice({ enrollmentRequest: vi.fn(async () => 'signed-request') });
  const devices = { dashboard, pairing, ...(also ? { [`dashboard:${also}`]: holds(also, 'Phone') } : {}) };
  const page = openPage({ at: `/pair.html${hash}`, devices, answers: {
    'GET /api/public/config': { audience: AUDIENCE, local: true }, 'GET /api/v1/whoami': { account: MINE },
    'GET /api/v1/devices': { items: [{ name: 'Phone', credentials: [{ state: 'active' }] }, { name: 'Old laptop', credentials: [{ state: 'revoked' }] }] },
    'GET /api/v1/account': { account: MINE, balance_microdollars: 2_500_000 }, 'GET /api/v1/account/recovery': { other_ways_in: waysIn }, ...answers
  } });
  if (also) sessionStorage.setItem('dba-tab-account', MINE);
  await import('./pair.js');
  return { ...page, dashboard, pairing };
}
/** Opens the link in the other screen's code and compares. */
async function compare(options = {}) {
  const page = await start(`#join-${CODE}`, { ...options, answers: { [at('/compare')]: OTHER, ...options.answers } });
  await appears('#pair-compare');
  press('#pair-compare');
  return page;
}

describe('the device that reads the code', () => {
  it('tells nobody anything until pressed, then shows both accounts', async () => {
    const { server, text } = await start(`#join-${CODE}`, { answers: { [at('/compare')]: OTHER } });
    await appears('#pair-compare');
    expect(server.calls.filter(call => call.route.includes('/pairings'))).toEqual([]);
    press('#pair-compare');
    await appears('#pair-different');
    expect(server.sent(at('/compare')).map(call => call.body)).toEqual([{ code: CODE }]);
    expect(shown('#pair-mine').textContent).toBe(MINE);
    expect(shown('#pair-theirs').textContent).toBe('zz99');
    expect(text()).toContain('$2.50');
    expect(text()).toContain('3 recovery codes');
    // Only devices in use say anything about an account.
    expect(text()).toContain('Its devicesPhone');
    expect(text()).not.toContain('Old laptop');
    expect(shown('#pair-not-merged').textContent).toContain('moved on tally');
    expect(server.sent(at('/join'))).toEqual([]);
  });

  it('says there is nothing to do when both are in one account', async () => {
    const { server } = await compare({ answers: { [at('/compare')]: { ...OTHER, same_account: true, account_ending: 'mine' } } });
    await appears('#pair-same');
    expect(shown('#pair-add-here')).toBeNull();
    expect(shown('#pair-need-another').textContent).toContain('Its Google or GitHub sign-in');
    expect(server.sent(at('/join'))).toEqual([]);
  });

  it.each([['#pair-add-here', 0], ['#pair-move-here', 1]])('joins the other account with %s, showing that it compared', async (button, left) => {
    const { server, dashboard } = await compare({ answers: { [at('/join')]: { ticket: 't', number: 42, by: 'Mac (Chrome)', account_ending: 'zz99' }, [at('/wait')]: { status: 'approved', credential: 'c' } } });
    await appears(button);
    press(button);
    await appears('#pair-number');
    expect(server.sent(at('/join')).map(call => call.body)).toEqual([{ code: CODE, request: 'signed-request', comparison: 'cmp_1' }]);
    expect(dashboard.revoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    await appears('#pair-joined');
    expect(dashboard.revoke).toHaveBeenCalledTimes(left);
  });

  it('does not offer to leave an account that nothing else opens, and says why', async () => {
    await compare({ waysIn: NONE });
    await appears('#pair-cannot-move');
    expect(shown('#pair-cannot-move').textContent).toContain('you would be locked out');
    expect(shown('#pair-move-here')).toBeNull();
    expect(shown('#pair-add-here')).toBeTruthy();
  });

  it('brings the other device to this account, and approves it here', async () => {
    let status = { status: 'open' };
    const { server } = await compare({ answers: { [at('/invite')]: { code: 'BBBB-2222', interval: 2 }, [at('/status')]: () => status } });
    await appears('#pair-bring');
    press('#pair-bring');
    await appears('#pair-invited');
    expect(server.sent(at('/invite')).map(call => call.body)).toEqual([{ code: CODE, comparison: 'cmp_1' }]);
    status = { status: 'read', number: 42, device: { name: 'Mac (Chrome)' }, account: MINE, same_network: true, ready: true };
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(shown('#pair-approve')?.hidden).toBe(false));
    expect(server.sent(at('/approve'))).toEqual([]);
  });

  it('says when the other device did not answer', async () => {
    const { text } = await compare({ answers: { [at('/invite')]: { code: 'BBBB-2222', interval: 2 }, [at('/status')]: { status: 'expired' } } });
    await appears('#pair-bring');
    press('#pair-bring');
    await appears('#pair-invited');
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(text()).toContain('did not answer in time'));
  });

  it('points to the other account when this browser is in it already', async () => {
    await compare({ also: 'acct_zz99' });
    await appears('#pair-here-too');
    expect(shown('#signed-in-here').textContent).toContain('acct_zz99');
  });

  it('compares when a typed code turns out to be from a signed-in device', async () => {
    const { server } = await start('', { answers: { [at('/offer')]: { code: 'AAAA-1111', url: `https://${AUDIENCE}/pair.html#join-AAAA-1111`, interval: 2 }, [at('/status')]: { status: 'open', nearby: [] },
      [at('/claim')]: refuse(409, 'pair_code_wrong_side'), [at('/compare')]: OTHER } });
    await appears('#pair-qr');
    type('#pair-type input', CODE);
    press('#pair-type button');
    await appears('#pair-different');
    expect(server.sent(at('/compare')).map(call => call.body)).toEqual([{ code: CODE }]);
  });

  it('says what else opens the account a new device needs, when this one is not in it', async () => {
    localStorage.setItem('dba-accounts-here', JSON.stringify([{ account: 'acct_needed', used: 5, provider: 'GitHub, @ann', sites: {} }]));
    await start(`#add-${CODE}`, { answers: { [at('/claim')]: refuse(409, 'account_mismatch', { expected_account: 'acct_needed', account_ending: 'mine' }) } });
    await appears('#pair-neither');
    expect(shown('#pair-neither').textContent).toContain('If neither of these is in acct_needed');
    expect(shown('#pair-used-before').textContent).toContain('acct_needed (GitHub, @ann)');
  });

  it('offers the needed account in this tab when the browser is in it too', async () => {
    await start(`#add-${CODE}`, { also: 'acct_needed', answers: { [at('/claim')]: refuse(409, 'account_mismatch', { expected_account: 'acct_needed' }) } });
    await appears('#pair-here-already');
    expect(shown('#pair-neither')).toBeNull();
    expect(shown('#pair-here-already [aria-label="Use acct_needed"]')).toBeTruthy();
  });
});

describe('the device whose code was read', () => {
  /** Shows a code, which another signed-in device then reads. `now.state` is the pairing's status. */
  async function showing(first, answers) {
    const now = { state: { status: 'open', nearby: [] } };
    const page = await start('', { answers: { [at('/offer')]: { code: CODE, url: `https://${AUDIENCE}/pair.html#join-${CODE}`, interval: 2 }, [at('/status')]: () => now.state, ...answers } });
    await appears('#pair-qr');
    now.state = first;
    await vi.advanceTimersByTimeAsync(2000);
    return { ...page, now };
  }
  const { comparison: _theirs, ...SEEN } = OTHER;

  it('shows both accounts, and goes on to approve when the other joins', async () => {
    const { now, server } = await showing(SEEN);
    await appears('#pair-choose-there');
    // The other way to move this browser would only confuse now.
    expect(shown('#pair-start-move')).toBeNull();
    expect(shown('#pair-theirs').textContent).toBe('zz99');
    now.state = { status: 'read', number: 42, device: { name: 'Mac' }, account: MINE, same_network: true, ready: true };
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(shown('#pair-approve')?.hidden).toBe(false));
    expect(server.sent(at('/approve'))).toEqual([]);
  });

  it('joins the other account only when pressed here', async () => {
    const { now, server } = await showing(SEEN, { [at('/join')]: { ticket: 't', number: 42, account_ending: 'zz99' } });
    await appears('#pair-choose-there');
    now.state = { ...SEEN, invite: 'BBBB-2222' };
    await vi.advanceTimersByTimeAsync(2000);
    await appears('#pair-asked');
    expect(server.sent(at('/join'))).toEqual([]);
    press('#pair-add-here');
    await appears('#pair-number');
    expect(server.sent(at('/join')).map(call => call.body)).toEqual([{ code: 'BBBB-2222', request: 'signed-request' }]);
  });

  it('can stop it', async () => {
    const { server, text } = await showing(SEEN, { [at('/deny')]: { status: 'denied' } });
    await appears('#pair-stop');
    press('#pair-stop');
    await vi.waitFor(() => expect(text()).toContain('Stopped. Nothing was changed.'));
    expect(server.sent(at('/deny')).map(call => call.body)).toEqual([{ code: CODE }]);
    expect(named('Show a code again')).toBeTruthy();
  });

  it('says so when both are in one account', async () => {
    await showing({ ...SEEN, same_account: true });
    await appears('#pair-same');
    expect(shown('#pair-choose-there')).toBeNull();
  });
});

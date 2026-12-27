// @vitest-environment jsdom
// Getting back into an account: what each way sends, what waits, and that a link in an email does nothing by itself.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, named, openPage, press, refuse, type, shown } from '../../test-utils/page.js';
import { DAY, HOUR } from '../../src/utils/time.js';

afterEach(closePage);


/** The recovery page. `finish` is the waiting recovery's: call its `end` or `fail`, or `say` what the server answers meanwhile. */
async function start({ device = {}, config = { audience: 'a' }, slot = 'joining', devices } = {}) {
  const wait = {};
  const dashboard = fakeDevice({
    recover: vi.fn(async ({ via }) => { dashboard.pending = { kind: `recover-${via ?? 'code'}`, number: 42 }; }),
    finish: vi.fn(({ onPending }) => new Promise((end, fail) => { Object.assign(wait, { say: onPending, fail, end: () => { dashboard.payload = { acct: 'acct_me' }; end(); } }); })),
    ...device
  });
  dashboard.forget = vi.fn(async () => { dashboard.payload = null; dashboard.pending = null; });
  const page = openPage({ at: '/recover.html', devices: { [slot]: dashboard, ...devices }, answers: { 'GET /api/public/config': config } });
  await import('./recover.js');
  await vi.waitFor(() => expect(shown('#recover-root .panel, #recover-root .notice, #recover-status')).toBeTruthy());
  return { ...page, dashboard, wait };
}
const isBack = () => vi.waitFor(() => expect(shown('#recovered-account')?.textContent).toBe('acct_me'));
const today = () => new Date().toISOString().slice(0, 10);

describe('choosing a way back', () => {
  it('uses a code at once', async () => {
    const { dashboard } = await start({ device: { recover: vi.fn(async () => { dashboard.payload = { acct: 'acct_me' }; }) } });
    type('#recover-code [name=account]', ' acct_me '); type('#recover-code [name=code]', 'AAAA-BBBB-CCCC ');
    press('#recover-code button');
    await isBack();
    expect(dashboard.recover.mock.calls).toEqual([[{ account: 'acct_me', code: 'AAAA-BBBB-CCCC', device: { name: `Mac (Chrome), recovered ${today()}` }, replace: true }]]);
    expect(dashboard.finish).not.toHaveBeenCalled();
  });

  it('says why a code was refused, and takes another', async () => {
    const { dashboard, text } = await start({ device: { recover: vi.fn(async () => { throw Object.assign(new Error('That code is not right'), { code: 'invalid_code', status: 403 }); }) } });
    type('#recover-code [name=account]', 'acct_me'); type('#recover-code [name=code]', 'x');
    press('#recover-code button');
    await vi.waitFor(() => expect(text()).toContain('That code is not right'));
    press('#recover-code button');
    await vi.waitFor(() => expect(dashboard.recover).toHaveBeenCalledTimes(2));
    expect(shown('#recovered-account')).toBeNull();
  });

  it('waits for a passkey or a device to approve', async () => {
    const { dashboard, wait } = await start();
    type('#recover-gate [name=account]', 'acct_me');
    press('#recover-gate button');
    await vi.waitFor(() => expect(shown('#recover-number')?.textContent).toBe('42'));
    expect(dashboard.recover.mock.calls[0][0]).toMatchObject({ account: 'acct_me', via: 'gate', replace: true });
    expect(shown('#recover-status').textContent).toBe('Waiting for approval…');
    wait.end();
    await isBack();
  });

  it('answers an email address the same whoever has it', async () => {
    const { dashboard, wait, text } = await start();
    type('#recover-email [name=email]', 'ann@example.com');
    press('#recover-email button');
    await vi.waitFor(() => expect(text()).toContain('If that address belongs to an account'));
    expect(dashboard.recover.mock.calls[0][0]).toMatchObject({ email: 'ann@example.com', via: 'email' });
    expect(dashboard.recover.mock.calls[0][0]).not.toHaveProperty('account');
    const ready_at = Date.now() + 3 * DAY;
    wait.say({ stage: 'waiting', ready_at });
    expect(shown('#recover-status').textContent).toBe(`The link was used. This browser gets in at ${new Date(ready_at).toLocaleString()}.`);
  });

  it('points at Google or GitHub only where there is one, and hides no other way when it cannot tell', async () => {
    await start({ config: { clerk_publishable_key: 'pk' } });
    expect(shown('#recover-sign-in')).toBeTruthy();
    await start({ config: refuse(503, 'unavailable') });
    expect(shown('#recover-sign-in')).toBeNull();
    expect(document.querySelectorAll('#recover-root form')).toHaveLength(3);
  });
});

it('offers no email where the server sends none', async () => {
  const { text } = await start({ config: { security_email: false } });
  expect(shown('#recover-email')).toBeNull();
  expect(document.querySelectorAll('#recover-root form')).toHaveLength(2);
  expect(text()).toContain('Without codes or a gate the account cannot be recovered');
});

describe('coming back to the page', () => {
  it('goes on with a recovery that waits', async () => {
    const { dashboard, wait } = await start({ device: { pending: { kind: 'recover-email' } } });
    expect(shown('form')).toBeNull();
    expect(dashboard.recover).not.toHaveBeenCalled();
    expect(dashboard.finish.mock.calls[0][0].timeoutMs).toBe(12 * HOUR);
    wait.end();
    await isBack();
  });

  it('says when it was refused, and lets the person start again', async () => {
    const { dashboard, wait } = await start({ device: { pending: { kind: 'recover-gate', number: 7 } } });
    wait.fail(new Error('A gate refused'));
    await vi.waitFor(() => expect(shown('#recover-status').textContent).toContain('A gate refused'));
    press(named('Try another way'));
    await vi.waitFor(() => expect(shown('#recover-code')).toBeTruthy());
    expect(dashboard.forget).toHaveBeenCalledOnce();
  });

  it('goes on with one that began before a browser could hold several accounts', async () => {
    const { wait } = await start({ slot: 'dashboard', device: { pending: { kind: 'recover-gate', number: 7 } } });
    expect(shown('#recover-number').textContent).toBe('7');
    wait.end();
    await isBack();
  });

  it('adds the account beside one this browser is a device of', async () => {
    const here = fakeDevice({ payload: { acct: 'acct_first', aud: ['a'] }, actions: ['dba:session'] });
    const { dashboard } = await start({ devices: { dashboard: here }, device: { recover: vi.fn(async () => { dashboard.payload = { acct: 'acct_me' }; }) } });
    expect(shown('#recover-beside').textContent).toContain('acct_first');
    type('#recover-code [name=account]', 'acct_me'); type('#recover-code [name=code]', 'AAAA');
    press('#recover-code button');
    await isBack();
    expect(here.revoke).not.toHaveBeenCalled();
    expect(here.payload.acct).toBe('acct_first');
    expect(sessionStorage.getItem('dba-tab-account')).toBe('acct_me');
  });
});

describe('a link from an email', () => {
  const VERIFY = 'POST /api/v1/account/email/verify'; const RECOVER = 'POST /api/v1/recover/email-link';
  async function open(hash, answers) {
    const page = openPage({ at: `/email-link.html${hash}`, answers });
    await import('./email-link.js');
    return page;
  }

  it.each([
    ['confirms an address', '#emv_1', VERIFY, { security_email_address: 'ann@example.com' }, 'ann@example.com now gets your security email'],
    ['starts a recovery', '#erl_1', RECOVER, { ready_at: Date.UTC(2027, 0, 2) }, 'Recovery started']
  ])('%s only when pressed, as nobody in particular', async (_what, hash, route, answer, said) => {
    const { server, text } = await open(hash, { [route]: answer });
    await vi.advanceTimersByTimeAsync(5000);
    expect(server.calls).toEqual([]);
    press('#email-link-root button');
    await vi.waitFor(() => expect(text()).toContain(said));
    const [{ body, headers }] = server.sent(route);
    expect(body).toEqual({ token: hash.slice(1) });
    expect(headers).not.toHaveProperty('Authorization');
    expect(() => press('#email-link-root button')).toThrow('cannot be pressed');
  });

  it('can be tried again when it failed', async () => {
    const { text } = await open('#erl_1', { [RECOVER]: refuse(503, 'unavailable') });
    press('#email-link-root button');
    await vi.waitFor(() => expect(text()).toContain('Refused: unavailable'));
    press('#email-link-root button');
  });

  it.each(['', '#other_1', '#EMV_1'])('offers nothing for “%s”', async hash => {
    const { text } = await open(hash);
    expect(text()).toContain('needs the link from your email');
    expect(shown('#email-link-root button')).toBeNull();
  });
});

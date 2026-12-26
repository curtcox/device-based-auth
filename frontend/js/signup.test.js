// @vitest-environment jsdom
// Making an account with only a browser and a card: what is agreed to and paid, and the ways back in offered after it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, named, openPage, press, refuse, type } from '../../test-utils/page.js';
import { MINUTE } from '../../src/utils/time.js';

afterEach(closePage);

const shown = selector => document.querySelector(selector);
const QUOTE = 'POST /api/v1/signup';
const quote = ({ body }) => ({ credit_cents: body.credit_cents, card_cost_cents: 45, topup_fee_cents: 0, total_cents: body.credit_cents + 45 });
const PAYMENT = { url: 'https://checkout.stripe.example/pay' };
const bytes = text => new TextEncoder().encode(text).buffer;
const GATE = { id: 'gate_1', setup: { public_key: { challenge: 'YWJj', user: { id: 'dXNlcg', name: 'a' }, excludeCredentials: [{ type: 'public-key', id: 'b2xk' }] } } };
const PASSKEY = { response: { clientDataJSON: bytes('client'), attestationObject: bytes('made') } };

/** The sign-up page. `requests` answers what the new device asks after it: "POST /path" → a value or refuse(…). */
async function start({ devices, device = {}, requests = {}, credentials, answers } = {}) {
  const wait = {}; const sent = [];
  const ask = async (path, { method, body }) => {
    sent.push({ route: `${method} ${path}`, body: body && JSON.parse(body) });
    const answer = requests[`${method} ${path}`];
    return Response.json(answer.refusal?.body ?? answer, { status: answer.refusal?.status ?? 200 });
  };
  const dashboard = fakeDevice({
    signUp: vi.fn(async () => PAYMENT),
    finish: vi.fn(() => new Promise((end, fail) => { Object.assign(wait, { fail, end: () => { dashboard.payload = { acct: 'acct_new' }; end(); } }); })),
    ...device
  });
  dashboard.forget = vi.fn(async () => { dashboard.payload = null; dashboard.pending = null; });
  const page = openPage({ at: '/signup.html', devices: { joining: dashboard, 'dashboard:acct_new': fakeDevice({ fetch: ask }), ...devices }, navigator: credentials ? { credentials } : {}, answers: { 'GET /api/public/config': { prices: { issue: 2000 } }, [QUOTE]: quote, ...answers } });
  await import('./signup.js');
  await vi.waitFor(() => expect(shown('#signup-form, #signup-status, #signup-root .notice')).toBeTruthy());
  return { ...page, dashboard, wait, sent };
}
const pending = { kind: 'signup', ticket: 'sgn_1' };
/** The page of an account that was just paid for. */
async function paid(options) {
  const page = await start({ ...options, device: { pending } });
  page.wait.end();
  await vi.waitFor(() => expect(shown('#signup-account')?.textContent).toBe('acct_new'));
  return page;
}

describe('the form', () => {
  it('says what will be paid, and says it again for another deposit', async () => {
    const { server } = await start();
    await vi.waitFor(() => expect(shown('#signup-quote').textContent).toBe('You pay $5.45: $5.00 of credit, $0.45 card cost.'));
    type('[name=credit]', '2000');
    await vi.waitFor(() => expect(shown('#signup-quote').textContent).toContain('You pay $20.45'));
    // Asking for the price is not signing up.
    expect(server.sent(QUOTE).map(call => call.query)).toEqual(['?dry_run=1', '?dry_run=1']);
  });

  it('needs the terms accepted', async () => {
    const { dashboard } = await start();
    press('#signup-form button');
    await vi.advanceTimersByTimeAsync(0);
    expect(dashboard.signUp).not.toHaveBeenCalled();
    type('[name=terms]', true);
    press('#signup-form button');
    expect(dashboard.signUp).toHaveBeenCalledOnce();
  });

  it('goes to pay for exactly what was chosen, once', async () => {
    const { dashboard, address } = await start();
    type('[name=credit]', '1000'); type('[name=name]', ' Desk '); type('[name=terms]', true);
    press('#signup-form button');
    expect(() => press('#signup-form button')).toThrow('cannot be pressed');
    await vi.waitFor(() => expect(address.assign.mock.calls).toEqual([[PAYMENT.url]]));
    expect(dashboard.signUp.mock.calls).toEqual([[{ creditCents: 1000, acceptTerms: true, device: { name: 'Desk' }, replace: true }]]);
  });

  it('can be sent again after a refusal', async () => {
    const { address, text } = await start({ device: { signUp: vi.fn(async () => { throw new Error('Payments are down'); }) } });
    type('[name=terms]', true);
    press('#signup-form button');
    await vi.waitFor(() => expect(text()).toContain('Payments are down'));
    expect(shown('#signup-form button').disabled).toBe(false);
    expect(address.assign).not.toHaveBeenCalled();
  });

  it('is shown to a browser that has an account only when asked for a second one', async () => {
    const here = fakeDevice({ payload: { acct: 'acct_me', aud: ['a'] }, actions: ['dba:session'] });
    const { text } = await start({ devices: { dashboard: here }, answers: { 'GET /api/public/config': { audience: 'a', prices: { issue: 2000 } } } });
    expect(text()).toContain('already signed in to an account, acct_me');
    expect(shown('#signup-form')).toBeNull();
    press('#sign-up-another');
    await vi.waitFor(() => expect(shown('#signup-form')).toBeTruthy());
    expect(here.revoke).not.toHaveBeenCalled();
  });
});

describe('back from paying', () => {
  it('waits for the payment, and does not ask for another', async () => {
    const { dashboard } = await start({ device: { pending } });
    expect(shown('#signup-status').textContent).toContain('Waiting for your payment');
    expect(shown('#signup-form')).toBeNull();
    expect(shown('#local-pay')).toBeNull();
    expect(dashboard.finish.mock.calls[0][0].timeoutMs).toBe(30 * MINUTE);
    expect(dashboard.signUp).not.toHaveBeenCalled();
  });

  it('keeps the key, which the payment is tied to, unless told to start over', async () => {
    const { dashboard, wait } = await start({ device: { pending } });
    wait.fail(new Error('Still waiting'));
    await vi.waitFor(() => expect(shown('#signup-status').textContent).toContain('Still waiting'));
    expect(dashboard.forget).not.toHaveBeenCalled();
    press(named('Start over'));
    await vi.waitFor(() => expect(shown('#signup-form')).toBeTruthy());
    expect(dashboard.forget).toHaveBeenCalledOnce();
  });
});

describe('ways back into the new account', () => {
  const GATES = 'POST /api/v1/gates'; const ACTIVATE = 'POST /api/v1/gates/gate_1/activate';
  const CODES = 'POST /api/v1/settings/recovery-codes'; const ACCEPT = 'POST /api/v1/account/recovery';

  it('registers a passkey that needs a PIN, fingerprint or face', async () => {
    const create = vi.fn(async () => PASSKEY);
    const { sent } = await paid({ credentials: { create }, requests: { [GATES]: GATE, [ACTIVATE]: { state: 'active' } } });
    press(named('Register a passkey'));
    await vi.waitFor(() => expect(shown('#signup-passkey').textContent).toContain('Passkey registered'));
    expect(sent).toEqual([
      { route: GATES, body: { kind: 'webauthn', label: 'Account passkey', user_verification: 'required' } },
      { route: ACTIVATE, body: { registration: { clientDataJSON: 'Y2xpZW50', attestationObject: 'bWFkZQ' } } }
    ]);
    const { publicKey } = create.mock.calls[0][0];
    expect([publicKey.challenge, publicKey.user.id, publicKey.excludeCredentials[0].id].map(b => new TextDecoder().decode(b))).toEqual(['abc', 'user', 'old']);
    // With a way back in, there is nothing to accept any more.
    expect(() => named('Accept having no way back')).toThrow();
  });

  it('counts no passkey that was not made', async () => {
    const { sent, text } = await paid({ credentials: { create: async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); } }, requests: { [GATES]: GATE } });
    press(named('Register a passkey'));
    await vi.waitFor(() => expect(text()).toContain('The passkey did not answer'));
    expect(sent.map(call => call.route)).toEqual([GATES]);
    expect(named('Register a passkey').disabled).toBe(false);
    expect(named('Accept having no way back')).toBeTruthy();
  });

  it('asks for nothing in a browser that has no passkeys', async () => {
    const { sent, text } = await paid();
    press(named('Register a passkey'));
    await vi.waitFor(() => expect(text()).toContain('cannot use passkeys'));
    expect(sent).toEqual([]);
  });

  it('shows the recovery sheet once, with the account it opens', async () => {
    const { sent } = await paid({ requests: { [CODES]: { account: 'acct_new', codes: ['AAAA-1', 'BBBB-2'] } } });
    press('#make-codes');
    await vi.waitFor(() => expect(shown('#recovery-sheet')).toBeTruthy());
    const sheet = shown('#recovery-sheet').textContent;
    expect(sheet).toMatch(/Account: acct_new\n\nAAAA-1\nBBBB-2\n\n.*https:\/\/devicebasedauth\.org\/recover\.html/);
    expect(decodeURIComponent(named('Download the sheet').getAttribute('href'))).toBe(`data:text/plain;charset=utf-8,${sheet}`);
    expect(() => press('#make-codes')).toThrow('cannot be pressed');
    expect(sent).toHaveLength(1);
  });

  it('says what to do when the ten minutes have passed', async () => {
    const { text } = await paid({ requests: { [CODES]: refuse(403, 'reverification_required') } });
    press('#make-codes');
    await vi.waitFor(() => expect(text()).toContain('The setup window expired'));
  });

  it('records that the owner wants none only when they say so', async () => {
    const { sent, text } = await paid({ requests: { [ACCEPT]: {} } });
    expect(sent).toEqual([]);
    press(named('Accept having no way back'));
    await vi.waitFor(() => expect(text()).toContain('you lose access to this account and its balance'));
    expect(sent).toEqual([{ route: ACCEPT, body: { acknowledge_no_recovery: true } }]);
  });
});

describe('a first passkey later on', () => {
  async function offer(create, answers) {
    const page = openPage({ at: '/app.html', navigator: { credentials: { create } }, answers });
    const first = await import('./first-passkey.js');
    shown('#main').replaceChildren(first.firstPasskeyOffer());
    return { ...page, ...first };
  }
  const WAITING = { gate: 'gate_1', label: 'Account passkey', requested_at: 1, active_at: Date.UTC(2027, 0, 5), added_by: { cid: 'crd_1', name: 'Laptop' } };

  it('is asked for as one that waits', async () => {
    const { server, text } = await offer(async () => PASSKEY, { 'POST /api/v1/gates': GATE, 'POST /api/v1/gates/gate_1/activate': { active_at: WAITING.active_at } });
    press('#first-passkey button');
    await vi.waitFor(() => expect(text()).toContain(`It starts on ${new Date(WAITING.active_at).toLocaleString()}`));
    expect(server.sent('POST /api/v1/gates')[0].body).toEqual({ kind: 'webauthn', label: 'Account passkey', user_verification: 'required', delayed: true });
  });

  it('can be offered again when it was cancelled', async () => {
    const { text } = await offer(async () => { throw Object.assign(new Error('x'), { name: 'NotAllowedError' }); }, { 'POST /api/v1/gates': GATE });
    press('#first-passkey button');
    await vi.waitFor(() => expect(text()).toContain('Nothing was added'));
    expect(shown('#first-passkey button').disabled).toBe(false);
  });

  it('is an alarm in every browser but the one that added it', async () => {
    const warn = async cid => {
      openPage({ at: '/app.html', devices: { dashboard: fakeDevice({ payload: { aud: ['a'], cid }, actions: ['dba:session'] }) }, answers: { 'GET /api/public/config': { audience: 'a' }, 'DELETE /api/v1/gates/gate_1': {} } });
      const [{ initAuth }, { firstPasskeyWarning }] = await Promise.all([import('./auth.js'), import('./first-passkey.js')]);
      await initAuth();
      let cancel; const onCancelled = vi.fn();
      shown('#main').replaceChildren(firstPasskeyWarning(WAITING, { onCancelled, confirmButton: (label, question, run) => { cancel = run; return document.createElement('button'); } }));
      return { cancel, onCancelled, said: shown('#main .notice') };
    };
    const mine = await warn('crd_1');
    expect(mine.said.className).toBe('notice info');
    const other = await warn('crd_2');
    expect(other.said.className).toBe('notice warn');
    expect(other.said.textContent).toContain('added by the browser “Laptop”');
    await other.cancel();
    expect(other.onCancelled).toHaveBeenCalledOnce();
  });
});

// @vitest-environment jsdom
// The pairing page, from both sides: opening a link moves nobody, and a device is added only by the owner's press.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, fakeDevice, named, openPage, press, refuse, type, shown, appears } from '../../test-utils/page.js';

afterEach(closePage);

const AUDIENCE = 'devicebasedauth.org';
const at = path => `POST /api/v1/pairings${path}`;
const CODE = 'K7QM-2X9D';
const NONE = { sign_ins: 0, dashboard_devices: 0, recovery_codes: 0, recovery_gates: 0, verified_email: false };

/** The pairing page with an address fragment; `account`: signed in to it with its own device. */
async function start(hash, { account, answers, waysIn = { ...NONE, recovery_codes: 3 }, navigator } = {}) {
  const dashboard = fakeDevice(account ? { payload: { acct: account, aud: [AUDIENCE], device: { name: 'Laptop' } }, actions: ['dba:session'] } : {});
  const pairing = fakeDevice({ enrollmentRequest: vi.fn(async () => 'signed-request') });
  const page = openPage({ at: `/pair.html${hash}`, devices: { dashboard, pairing }, navigator, answers: {
    'GET /api/public/config': { audience: AUDIENCE, local: true }, 'GET /api/v1/whoami': { account }, 'GET /api/v1/devices': { items: [] },
    'GET /api/v1/account': { account, balance_microdollars: 1_000_000 }, 'GET /api/v1/account/recovery': { other_ways_in: waysIn }, ...answers
  } });
  await import('./pair.js');
  await vi.waitFor(() => expect(shown('#pair-root').children.length).toBeGreaterThan(0));
  return { ...page, dashboard, pairing };
}

describe('a new device reads a signed-in one', () => {
  const read = { ticket: 't1', number: 42, by: 'Laptop', account_ending: 'x9' };
  /** The other device's answer, once it has one. */
  const waits = answer => ({ [at('/join')]: read, [at('/wait')]: () => answer.now ?? { status: 'read' } });

  it('asks nothing until pressed, and spends the code once', async () => {
    const { server, address, pairing } = await start(`#join-${CODE}`, { answers: waits({}) });
    await appears('#pair-join');
    expect(address.hash).toBe('');
    expect(server.sent(at('/join'))).toEqual([]);
    press('#pair-join');
    await appears('#pair-number');
    expect(shown('#pair-number').textContent).toBe('42');
    expect(server.sent(at('/join')).map(call => call.body)).toEqual([{ code: CODE, request: 'signed-request' }]);
    // A key of its own, made afresh.
    expect(pairing.forget).toHaveBeenCalledBefore(pairing.enrollmentRequest);
  });

  it('adds the new account beside its present one, once the other device approves', async () => {
    const answer = {};
    const { dashboard, pairing, server, text } = await start(`#join-${CODE}`, { account: 'acct_old', answers: waits(answer) });
    await appears('#pair-join');
    expect(shown('#pair-adds').textContent).toContain('This browser stays signed in to acct_old too.');
    press('#pair-join');
    await appears('#pair-number');
    // The new key asks; the account this browser is in has no part in it.
    expect(server.sent(at('/join'))[0].headers).not.toHaveProperty('Authorization');
    await vi.advanceTimersByTimeAsync(4000);
    expect(dashboard.revoke).not.toHaveBeenCalled();
    answer.now = { status: 'approved', credential: 'new-credential' };
    await vi.advanceTimersByTimeAsync(2000);
    await appears('#pair-joined');
    expect(pairing.keep).toHaveBeenCalledWith('new-credential', null);
    expect(dashboard.revoke).not.toHaveBeenCalled();
    expect(text()).toContain('It is still signed in to acct_old as well.');
    expect(sessionStorage.getItem('dba-tab-account')).toBe('acct_new');
  });

  describe('whose passkey may be on the new one', () => {
    const LINK = 'https://devicebasedauth.org/gate.html#dbag_x.y';
    const REQUEST = { id: 'gr_1', factors: { rp_id: AUDIENCE, salt: 's', entries: [{ gates: [{ id: 'totp_1', kind: 'totp' }, { id: 'gate_1', kind: 'webauthn', credential_id: 'a2V5' }] }] } };
    const ANSWER = 'POST /api/v1/gate-links/dbag_x.y/answer';
    const asked = { ...waits({ now: { status: 'read', confirm_url: LINK } }), 'GET /api/v1/gate-links/dbag_x.y': REQUEST, [ANSWER]: { status: 'allowed' } };
    async function offered(get) {
      const page = await start(`#join-${CODE}`, { answers: asked, navigator: { credentials: { get } } });
      await appears('#pair-join'); press('#pair-join');
      await appears('#pair-number');
      expect(shown('#pair-answer')).toBeNull();
      await vi.advanceTimersByTimeAsync(2000);
      await appears('#pair-answer');
      type('[name=confirm-number]', '17');
      // The next look at the pairing leaves what was typed.
      await vi.advanceTimersByTimeAsync(2000);
      press('#pair-answer-here');
      return page;
    }

    it('answers with it here, and waits for the approval', async () => {
      const bytes = text => new TextEncoder().encode(text).buffer;
      const { server } = await offered(async () => ({ rawId: bytes('key'), response: { clientDataJSON: bytes('c'), authenticatorData: bytes('a'), signature: bytes('s') } }));
      await appears('#pair-answered');
      expect(server.sent(ANSWER).map(call => call.body)).toMatchObject([{ entry: 0, gate: 'gate_1', decision: 'allow', number: '17', webauthn: { credential_id: 'a2V5' } }]);
      expect(shown('#pair-number').textContent).toBe('42');
    });

    it('says where to go on when it is not here either', async () => {
      const { server } = await offered(async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); });
      await appears('#pair-not-here');
      expect(shown('#pair-not-here').textContent).toContain('It is on neither device');
      expect(server.sent(ANSWER)).toEqual([]);
      expect(shown('#pair-answer-here').disabled).toBe(false);
    });
  });

  it('leaves its present account when it asked to move, and only once approved', async () => {
    const answer = {};
    const { dashboard, text } = await start('#move', { account: 'acct_old', answers: { ...waits(answer), 'POST /api/v1/pairings': { code: 'AAAA-1111', url: 'https://devicebasedauth.org/pair.html#add-AAAA-1111', ticket: 't0', interval: 2 } } });
    await appears('#pair-code');
    expect(shown('#pair-moves').textContent).toContain('still opens with: 3 recovery codes');
    await vi.advanceTimersByTimeAsync(4000);
    expect(dashboard.revoke).not.toHaveBeenCalled();
    answer.now = { status: 'approved', credential: 'new-credential' };
    await vi.advanceTimersByTimeAsync(4000);
    await appears('#pair-joined');
    expect(dashboard.revoke).toHaveBeenCalledOnce();
    expect(text()).toContain('It has left acct_old, which keeps its balance and data. That account opens with: 3 recovery codes.');
  });

  it('does not move the only way out of an account', async () => {
    const { server } = await start('#move', { account: 'acct_old', waysIn: NONE });
    await appears('#pair-only-way');
    expect(server.sent('POST /api/v1/pairings')).toEqual([]);
  });

  it.each([
    ['refused', { status: 'denied' }, 'The other device refused'],
    ['ran out', { status: 'expired' }, 'Nobody approved it within 10 minutes'],
    ['is gone', refuse(410, 'gone'), 'Nobody approved it within 10 minutes']
  ])('changes nothing when the request %s', async (_how, now, said) => {
    const { dashboard, pairing, text } = await start(`#join-${CODE}`, { account: 'acct_old', answers: waits({ now }) });
    await appears('#pair-join');
    press('#pair-join');
    await appears('#pair-number');
    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() => expect(text()).toContain(said));
    expect(dashboard.revoke).not.toHaveBeenCalled();
    expect(pairing.keep).not.toHaveBeenCalled();
  });

  it('goes on waiting through a failed look', async () => {
    const answer = { now: refuse(503, 'unavailable') };
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await start(`#join-${CODE}`, { answers: waits(answer) });
    await appears('#pair-join');
    press('#pair-join');
    await appears('#pair-number');
    await vi.advanceTimersByTimeAsync(2000);
    answer.now = { status: 'approved', credential: 'c' };
    await vi.advanceTimersByTimeAsync(2000);
    await appears('#pair-joined');
  });

  it('goes on after a look that never ends', async () => {
    const answer = { now: new Promise(() => {}) };
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { server } = await start(`#join-${CODE}`, { answers: waits(answer) });
    await appears('#pair-join');
    press('#pair-join');
    await appears('#pair-number');
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.sent(at('/wait'))).toHaveLength(1);
    answer.now = { status: 'approved', credential: 'c' };
    await vi.advanceTimersByTimeAsync(17_000);
    await appears('#pair-joined');
    expect(warned).toHaveBeenCalledOnce();
  });

  it('can show a code instead when the one read is no good', async () => {
    const { text } = await start(`#join-${CODE}`, { answers: { [at('/join')]: refuse(404, 'unknown_code') } });
    await appears('#pair-join');
    press('#pair-join');
    await vi.waitFor(() => expect(text()).toContain('Refused: unknown_code'));
    expect(named('Show a code here instead')).toBeTruthy();
  });
});

describe('a new device shows a code', () => {
  const opened = { code: 'AAAA-1111', url: 'https://devicebasedauth.org/pair.html#add-AAAA-1111', ticket: 't0', interval: 2, nearby_number: 1234 };

  it('shows it, and then who read it', async () => {
    let state = { status: 'open' };
    await start('', { answers: { 'POST /api/v1/pairings': opened, [at('/wait')]: () => state } });
    await appears('#pair-qr svg');
    expect(shown('#pair-code').textContent).toBe('AAAA-1111');
    expect(shown('#pair-nearby-number').textContent).toContain('1234');
    state = { status: 'read', number: 7, by: null, account_ending: 'zz' };
    await vi.advanceTimersByTimeAsync(2000);
    await appears('#pair-number');
    expect(shown('#pair-waiting').textContent).toContain('A signed-in browser is adding this device to the account whose id ends in zz');
  });

  it('stops making codes when nobody uses them', async () => {
    const { server } = await start('', { answers: { 'POST /api/v1/pairings': opened, [at('/wait')]: { status: 'expired' } } });
    await appears('#pair-qr');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(server.sent('POST /api/v1/pairings')).toHaveLength(5);
    press(named('Show a new code'));
    await vi.advanceTimersByTimeAsync(100);
    expect(server.sent('POST /api/v1/pairings')).toHaveLength(6);
  });

  it('takes a typed code however it is written, and nothing else', async () => {
    const { server, text } = await start('', { answers: { 'POST /api/v1/pairings': opened, [at('/wait')]: { status: 'open' }, [at('/join')]: { ticket: 't', number: 1 } } });
    await appears('#pair-qr');
    type('#pair-type input', 'K7Q');
    press('#pair-type button');
    expect(text()).toContain('A code has 8 letters and digits');
    type('#pair-type input', 'k7qm 2x9d');
    press('#pair-type button');
    await appears('#pair-waiting');
    expect(server.sent(at('/join'))[0].body.code).toBe(CODE);
  });
});

describe('a signed-in device adds a new one', () => {
  const state = more => ({ status: 'read', number: 42, device: { name: 'iPhone (Safari)' }, account: 'acct_me', same_network: true, ready: true, expires_at: Math.floor(Date.now() / 1000) + 600, ...more });
  const adds = (more, answers) => ({ account: 'acct_me', answers: { [at('/claim')]: { code: CODE }, [at('/status')]: () => (typeof more === 'function' ? more() : state(more)), [at('/approve')]: { status: 'approved' }, [at('/deny')]: { status: 'denied' }, ...answers } });
  const mayApprove = () => vi.waitFor(() => expect(shown('#pair-approve')?.hidden).toBe(false));

  it('shows which device it is, and adds it only when approved', async () => {
    const { server } = await start(`#add-${CODE}`, adds());
    await mayApprove();
    expect(server.sent(at('/claim')).map(call => call.body)).toEqual([{ code: CODE }]);
    expect(shown('#pair-number').textContent).toBe('42');
    expect(shown('[name=device-name]').value).toBe('iPhone (Safari)');
    expect(server.sent(at('/approve'))).toEqual([]);
    type('[name=device-name]', ' Ann’s phone ');
    press('#pair-approve');
    expect(() => press('#pair-approve')).toThrow('cannot be pressed');
    await appears('#pair-added');
    expect(server.sent(at('/approve')).map(call => call.body)).toEqual([{ code: CODE, device_name: 'Ann’s phone' }]);
  });

  it('cannot be approved before it is known which device it is', async () => {
    const { server } = await start(`#add-${CODE}`, adds(() => new Promise(() => {})));
    await appears('#pair-approve');
    expect(() => press('#pair-approve')).toThrow('cannot be pressed');
    expect(server.sent(at('/approve'))).toEqual([]);
  });

  it('numbers a name that a device in use has already', async () => {
    const device = (name, s) => ({ name, credentials: [{ state: s }] });
    await start(`#add-${CODE}`, adds({}, { 'GET /api/v1/devices': { items: [device('iPhone (Safari)', 'active'), device('iPhone (Safari) 2', 'revoked')] } }));
    await mayApprove();
    expect(shown('[name=device-name]').value).toBe('iPhone (Safari) 2');
  });

  it('warns when the two are on different networks', async () => {
    await start(`#add-${CODE}`, adds({ same_network: false }));
    await mayApprove();
    expect(shown('.notice.warn #pair-network').textContent).toContain('they would get into your account');
  });

  it('denies, and tells the device', async () => {
    const { server, text } = await start(`#add-${CODE}`, adds({ ready: false, confirmation: { status: 'sign_in_again', max_age_minutes: 10, gates: [] } }));
    await appears('#sign-in-again');
    expect(() => press('#pair-approve')).toThrow('cannot be pressed');
    press('#pair-deny');
    await vi.waitFor(() => expect(text()).toContain('The device was not added'));
    expect(server.sent(at('/deny')).map(call => call.body)).toEqual([{ code: CODE }]);
    expect(server.sent(at('/approve'))).toEqual([]);
  });

  it('stops when another of the owner’s windows decided it', async () => {
    let now = state();
    const { text } = await start(`#add-${CODE}`, adds(() => now));
    await mayApprove();
    now = state({ status: 'approved' });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(text()).toContain('This request is already approved.'));
    expect(shown('#pair-approve')).toBeNull();
  });

  it('can be tried again when approving failed', async () => {
    const { text } = await start(`#add-${CODE}`, adds({}, { [at('/approve')]: refuse(503, 'unavailable') }));
    await mayApprove();
    press('#pair-approve');
    await vi.waitFor(() => expect(text()).toContain('Refused: unavailable'));
    expect(shown('#pair-approve').disabled).toBe(false);
  });

  describe('that has a passkey', () => {
    const bytes = text => new TextEncoder().encode(text).buffer;
    const gate = { id: 'gate_1', kind: 'webauthn', label: 'Key', credential_id: 'a2V5' }; // "key"
    const REVERIFY = 'POST /api/v1/session/reverify';
    const asks = { [REVERIFY]: ({ body }) => (body.gate ? { status: 'reverified' } : { status: 'pending', gate_request: { id: 'gr_1', factors: { rp_id: AUDIENCE, salt: 's', entries: [{ gates: [gate] }] } } }) };
    const WAYS = { google_or_github: false, recovery_codes_left: 0, recovery_email: null };
    const withKey = (get, { ways = WAYS, more = {}, now = {} } = {}) => ({ ...adds(() => state({ ready: false, confirmation: { status: 'ask_gate', gates: [gate], ways }, ...now }), { ...asks, ...more }), navigator: { credentials: { get } } });
    const silent = async () => { throw Object.assign(new Error('no'), { name: 'NotAllowedError' }); };

    it('confirms with it first, in the same press', async () => {
      const get = vi.fn(async () => ({ rawId: bytes('key'), response: { clientDataJSON: bytes('c'), authenticatorData: bytes('a'), signature: bytes('s') } }));
      const { server } = await start(`#add-${CODE}`, withKey(get));
      await mayApprove();
      // Nobody can know yet whether this device has it, so the page does not say so.
      expect(shown('#pair-approve').textContent).toBe('Approve with a passkey on this device');
      press('#pair-approve');
      await appears('#pair-added');
      expect(get.mock.calls[0][0].publicKey).toMatchObject({ rpId: AUDIENCE, allowCredentials: [{ type: 'public-key' }] });
      expect(server.sent(REVERIFY)[1].body).toMatchObject({ gate: 'gate_1', webauthn: { credential_id: 'a2V5' } });
      const order = server.calls.map(call => call.route).filter(route => [REVERIFY, at('/approve')].includes(route));
      expect(order).toEqual([REVERIFY, REVERIFY, at('/approve')]);
    });

    it('expects it here only once it has answered here, and no longer when it does not', async () => {
      localStorage.setItem('dba-passkeys-here', '["gate_1"]');
      const { server, text } = await start(`#add-${CODE}`, withKey(silent));
      await mayApprove();
      expect(shown('#pair-approve').textContent).toBe('Approve with your passkey');
      press('#pair-approve');
      await vi.waitFor(() => expect(text()).toContain('the passkey is not on it'));
      await vi.waitFor(() => expect(shown('#pair-approve').textContent).toBe('Approve with a passkey on this device'));
      expect(text()).toContain('choose where it is');
      expect(server.sent(at('/approve'))).toEqual([]);
    });

    it('lets the other device answer with it, and can then approve', async () => {
      const now = {}; let answer = { status: 'pending', gate_request: { number: '17', retry_after: 2 } };
      const get = vi.fn();
      const { server } = await start(`#add-${CODE}`, withKey(get, { now, more: { [at('/ask')]: () => answer, [REVERIFY]: () => answer } }));
      await mayApprove();
      press('#pair-passkey-there');
      await appears('#pair-confirm-number');
      expect(shown('#pair-confirm-number').textContent).toBe('17');
      await vi.advanceTimersByTimeAsync(2000);
      expect(shown('#pair-confirm-number')).not.toBeNull();
      answer = { status: 'reverified' }; Object.assign(now, { ready: true, confirmation: { status: 'confirmed', confirmed_until: Date.now() + 600_000, gates: [gate], ways: WAYS } });
      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() => expect(shown('#pair-approve').textContent).toBe('Approve'));
      expect(shown('#pair-confirm-number')).toBeNull();
      expect(shown('#pair-passkey-there').hidden).toBe(true);
      press('#pair-approve');
      await appears('#pair-added');
      expect(get).not.toHaveBeenCalled();
      expect(server.sent(at('/ask')).map(call => call.body)).toEqual([{ code: CODE }]);
    });

    it('says so when the other device did not answer either', async () => {
      const { text, server } = await start(`#add-${CODE}`, withKey(silent, { more: { [at('/ask')]: { status: 'pending', gate_request: { number: '17', retry_after: 2 } }, [REVERIFY]: { status: 'denied' } } }));
      await mayApprove();
      press('#pair-passkey-there');
      await appears('#pair-confirm-number');
      await vi.advanceTimersByTimeAsync(2000);
      await vi.waitFor(() => expect(text()).toContain('The passkey did not confirm it in time'));
      expect(shown('#pair-passkey-there').disabled).toBe(false);
      expect(server.sent(at('/approve'))).toEqual([]);
    });

    it.each([
      [{ recovery_codes_left: 3 }, 'use one of your 3 unused recovery codes'],
      [{ google_or_github: true }, 'sign in with the Google or GitHub account'],
      [{}, 'What to do if the passkey is lost']
    ])('when neither device has it, names what the account has: %j', async (ways, said) => {
      await start(`#add-${CODE}`, withKey(silent, { ways: { ...WAYS, ...ways } }));
      await appears('#pair-own-ways');
      expect(shown('#pair-own-ways').textContent).toContain(said);
      expect(shown('#pair-other-ways #confirm-now')).not.toBeNull();
    });
  });

  it('asks a browser that is not signed in to do that first, and keeps the code', async () => {
    const { server } = await start(`#add-${CODE}`, { ...adds(), account: undefined, answers: { ...adds().answers, 'GET /api/v1/whoami': { account: 'dev' } } });
    await appears('#pair-not-signed-in');
    expect(server.sent(at('/claim'))).toEqual([]);
    await appears('#local-sign-in');
    press('#local-sign-in button');
    await mayApprove();
    expect(server.sent(at('/claim')).map(call => call.body)).toEqual([{ code: CODE }]);
  });

  describe('without a code', () => {
    const offered = nearby => adds({}, { [at('/offer')]: { code: 'BBBB-2222', url: 'https://devicebasedauth.org/pair.html#join-BBBB-2222', interval: 2 }, [at('/status')]: ({ body }) => (body.code === CODE ? state() : { status: 'open', nearby }) });

    it('lists devices waiting on this network, and takes the number one shows', async () => {
      const bad = '<img src=x>';
      const { server, text } = await start('', offered([bad, 'b', 'c', null, 'e', 'f', 'g'].map(name => ({ name }))));
      await appears('#pair-qr');
      expect(shown('#pair-nearby').hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(shown('#pair-nearby').hidden).toBe(false);
      expect(shown('#pair-nearby-names').textContent).toBe(`“${bad}”, “b”, “c”, “Unnamed device”, “e” and 2 more`);
      type('[name=nearby]', '12a4');
      press('#pair-nearby-use');
      expect(text()).toContain('The number has 4 digits');
      expect(server.sent(at('/claim'))).toEqual([]);
      type('[name=nearby]', '0042');
      press('#pair-nearby-use');
      await mayApprove();
      expect(server.sent(at('/claim')).map(call => call.body)).toEqual([{ nearby_number: '0042' }]);
      expect(server.sent(at('/approve'))).toEqual([]);
    });

    it('offers to move this browser instead', async () => {
      const { server } = await start('', { ...offered([]), answers: { ...offered([]).answers, 'POST /api/v1/pairings': { code: 'CCCC-3333', url: 'https://devicebasedauth.org/pair.html#add-CCCC-3333', ticket: 't', interval: 2 }, [at('/wait')]: { status: 'open' } } });
      await appears('#pair-start-move');
      press('#pair-start-move');
      await appears('#pair-moves');
      await vi.waitFor(() => expect(server.sent('POST /api/v1/pairings')).toHaveLength(1));
    });
  });
});

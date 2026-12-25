// @vitest-environment jsdom
// The approval page: what it sends for the owner's decision, when it lets them decide, and who it tells.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, openPage, press, refuse, type } from '../../test-utils/page.js';
import { MINUTE } from '../../src/utils/time.js';

afterEach(closePage);

const DESCRIBE = 'POST /api/v1/enrollments/describe';
const READINESS = 'POST /api/v1/enrollments/readiness';
const APPROVE = 'POST /api/v1/enrollments/approve';
const DENY = 'POST /api/v1/enrollments/deny';
const GRANTS = [{ actions: ['paste:read', 'paste:create'] }];
const READY = { ready: true, needs: [], account: 'ann', price_microdollars: 2000, balance_microdollars: 9000 };
const needing = need => ({ ...READY, ready: false, needs: [{ need, message: 'Unknown site' }] });

const info = more => ({
  enrollment_id: 'enr_1', status: 'pending', jkt: 'thumb', aud: ['hashbin.org'], device: { name: 'Laptop', kind: 'cli' }, grants: GRANTS, descriptions: ['Read and create pastes'],
  audiences: [{ name: 'hashbin.org', actions: [] }], lifetime_seconds: 86400, price_microdollars: 2000, expires_at: Math.floor(Date.now() / 1000) + 600, ...more
});

/** Open the approval page as account ann, and wait until it has read the request. */
async function start({ request = {}, answers, local = 'ann', opener, draft } = {}) {
  const page = openPage({ at: '/approve.html#ticket', answers: {
    'GET /api/public/config': { audience: 'devicebasedauth.org', local: true }, 'GET /api/v1/whoami': { account: 'ann' }, 'GET /api/v1/account': { account: 'ann', created_at: 0, balance_microdollars: 9000 },
    'GET /api/v1/gates': { items: [] }, [DESCRIBE]: info(request), [READINESS]: READY, [APPROVE]: { cid: 'crd_1', credential: 'signed', cost_microdollars: 2000 }, [DENY]: {}, ...answers
  } });
  if (local) localStorage.setItem('dba-local-user', local);
  if (draft) sessionStorage.setItem('dba-approve:enr_1', JSON.stringify(draft));
  if (opener) vi.stubGlobal('opener', opener);
  await import('./approve.js');
  await vi.waitFor(() => expect(page.text()).not.toContain('Loading the request'));
  return page;
}
const shown = selector => document.querySelector(selector);
const mayApprove = () => vi.waitFor(() => expect(shown('#approve-button').hidden).toBe(false));
const appears = selector => vi.waitFor(() => expect(shown(selector)).toBeTruthy());
/** The body of the one request sent to `route`. */
const only = async (server, route) => { await vi.waitFor(() => expect(server.sent(route)).toHaveLength(1)); return server.sent(route)[0].body; };

describe('deciding', () => {
  it('approves exactly what was asked when nothing was changed', async () => {
    const { server, text } = await start();
    await mayApprove();
    press('#approve-button');
    expect(await only(server, APPROVE)).toEqual({ request: 'ticket' });
    await vi.waitFor(() => expect(text()).toContain('Approved — the device will pick up its credential'));
    expect(text()).toContain('$0.002');
  });

  it('sends what the owner changed, and nothing else', async () => {
    const { server } = await start();
    await mayApprove();
    type('[name=device_name]', '  Work laptop ');
    type('[name=lifetime]', '2'); type('[name=unit]', 'hours');
    type('[name=grants]', '[{"actions":["paste:read"]}]');
    expect(shown('#edited-descriptions').children).toHaveLength(1);
    press('#approve-button');
    expect(await only(server, APPROVE)).toEqual({ request: 'ticket', device_name: 'Work laptop', lifetime_seconds: 7200, grants: [{ actions: ['paste:read'] }] });
  });

  it.each([['not JSON', '[{'], ['not grants', '[{"actions":[]}]']])('does not approve grants that are %s', async (_what, grants) => {
    const { server } = await start();
    await mayApprove();
    type('[name=grants]', grants);
    expect(shown('#approve-form .problems').textContent).not.toBe('');
    press('#approve-button');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.sent(APPROVE)).toEqual([]);
  });

  it('denies without needing anything first', async () => {
    const { server, text } = await start({ answers: { [READINESS]: needing('credit') } });
    await appears('#readiness');
    press('#deny-button');
    expect(await only(server, DENY)).toEqual({ request: 'ticket' });
    await vi.waitFor(() => expect(text()).toContain('The device will not get a credential'));
    expect(server.sent(APPROVE)).toEqual([]);
  });

  it('decides once, however often the button is pressed', async () => {
    let finish;
    const { server } = await start({ answers: { [APPROVE]: () => new Promise(resolve => { finish = resolve; }) } });
    await mayApprove();
    press('#approve-button');
    expect(() => press('#approve-button')).toThrow('cannot be pressed');
    expect(() => press('#deny-button')).toThrow('cannot be pressed');
    await vi.waitFor(() => expect(finish).toBeTruthy());
    finish({ cid: 'crd_1' });
    await vi.waitFor(() => expect(shown('#approve-form')).toBeNull());
    expect(server.sent(APPROVE)).toHaveLength(1);
  });

  it('can be tried again after a refusal that the owner can fix', async () => {
    const { text } = await start({ answers: { [APPROVE]: refuse(402, 'insufficient_balance', { price_microdollars: 2000, needed_microdollars: 500 }) } });
    await mayApprove();
    press('#approve-button');
    await vi.waitFor(() => expect(text()).toContain('you need $0.0005 (500 µ$) more'));
    expect(shown('#approve-button').disabled).toBe(false);
    expect(shown('#deny-button').disabled).toBe(false);
  });
});

describe('before the owner may approve', () => {
  it('keeps Approve away until the server says nothing is missing', async () => {
    let state = needing('credit');
    await start({ answers: { [READINESS]: () => state } });
    await appears('#add-credit');
    expect(() => press('#approve-button')).toThrow('cannot be pressed');
    state = READY;
    window.dispatchEvent(new Event('focus'));
    await mayApprove();
    expect(shown('#readiness')).toBeNull();
  });

  it('does not take Enter in a field for Approve while something is missing', async () => {
    const { server } = await start({ answers: { [READINESS]: needing('credit') } });
    await appears('#readiness');
    shown('#approve-form').requestSubmit();
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.sent(APPROVE)).toEqual([]);
  });

  it('asks again about the owner’s edits, once they stop typing', async () => {
    const { server } = await start();
    await mayApprove();
    const before = server.sent(READINESS).length;
    type('[name=lifetime]', '3'); await vi.advanceTimersByTimeAsync(200); type('[name=lifetime]', '30');
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.sent(READINESS).slice(before).map(call => call.body)).toEqual([{ request: 'ticket', lifetime_seconds: 30 * 86400 }]);
  });

  it('stops when the request was decided in another window', async () => {
    let state = READY;
    const { server } = await start({ answers: { [READINESS]: () => state } });
    await mayApprove();
    state = refuse(409, 'already_decided');
    window.dispatchEvent(new Event('focus'));
    await appears('#decided-elsewhere');
    expect(shown('#approve-form')).toBeNull();
    const asked = server.sent(READINESS).length;
    window.dispatchEvent(new Event('focus'));
    await vi.advanceTimersByTimeAsync(1000);
    expect(server.sent(READINESS)).toHaveLength(asked);
  });

  it('keeps what was typed when another tab changed the account', async () => {
    let state = READY;
    const { address } = await start({ request: { requested_account: 'ann' }, answers: { [READINESS]: () => state } });
    await mayApprove();
    type('[name=device_name]', 'Work laptop');
    state = refuse(403, 'account_mismatch', { account: 'bob' });
    window.dispatchEvent(new Event('focus'));
    await vi.waitFor(() => expect(address.reload).toHaveBeenCalled());
    expect(JSON.parse(sessionStorage.getItem('dba-approve:enr_1'))).toContainEqual(['device_name', 'Work laptop']);
  });

  it('puts back what was typed, once', async () => {
    await start({ draft: [['device_name', 'Work laptop'], ['confirm_on', true], ['gone', 'x']] });
    expect(shown('[name=device_name]').value).toBe('Work laptop');
    expect(shown('[name=confirm_on]').checked).toBe(true);
    expect(sessionStorage.getItem('dba-approve:enr_1')).toBeNull();
  });
});

describe('who may approve', () => {
  it('shows another account the request but no form', async () => {
    const { text } = await start({ request: { requested_account: 'bob' }, answers: { 'GET /api/v1/whoami': refuse(403, 'account_mismatch', { account: 'ann' }) } });
    await appears('#other-account-signed-in');
    expect(text()).toContain('Read and create pastes');
    expect(shown('#approve-form')).toBeNull();
  });

  it('treats the only account the sites accept as the one named', async () => {
    const { server } = await start({ request: { accepted_accounts: ['bob'] }, answers: { 'GET /api/v1/whoami': refuse(403, 'account_mismatch', { account: 'ann' }) } });
    await appears('#other-account-signed-in');
    expect(server.sent('GET /api/v1/whoami')[0].headers['DBA-Account']).toBe('bob');
  });

  it('signs a visitor in, then shows the form', async () => {
    await start({ local: null });
    await appears('#local-sign-in');
    expect(shown('#approve-form')).toBeNull();
    expect(shown('#approve-intro').hidden).toBe(true);
    press('#local-sign-in button');
    await appears('#approve-form');
    expect(shown('#local-sign-in')).toBeNull();
    expect(shown('#approve-intro').hidden).toBe(false);
  });

  it.each([
    ['ended', refuse(400, 'invalid_enrollment'), 'invalid or has expired'],
    ['was decided', info({ status: 'approved' }), 'already approved'],
    ['cannot be read', refuse(503, 'unavailable'), 'Refused: unavailable']
  ])('offers no decision on a request that %s', async (_what, described, said) => {
    const { text } = await start({ answers: { [DESCRIBE]: described } });
    expect(text()).toContain(said);
    expect(shown('#approve-form')).toBeNull();
  });
});

describe('the page that asked', () => {
  const asked = { return_origin: 'https://app.example', requested_by: 'https://app.example' };

  it('is told the decision, at its own address only', async () => {
    const opener = { postMessage: vi.fn() };
    const { text } = await start({ request: asked, opener });
    await mayApprove();
    press('#approve-button');
    await vi.waitFor(() => expect(text()).toContain('You can close this window'));
    expect(opener.postMessage.mock.calls).toEqual([[{ source: 'devicebasedauth', type: 'enrollment', status: 'approved', credential: 'signed', cid: 'crd_1', enrollment_id: 'enr_1' }, 'https://app.example']]);
  });

  it('is sent nothing when the request names no address', async () => {
    const opener = { postMessage: vi.fn() };
    const { text } = await start({ opener });
    await mayApprove();
    press('#approve-button');
    await vi.waitFor(() => expect(text()).toContain('the device will pick up its credential'));
    expect(opener.postMessage).not.toHaveBeenCalled();
  });

  it('is named, with a warning when others share its address', async () => {
    const { text } = await start({ request: { return_origin: 'https://ann.github.io', requested_by: 'https://ann.github.io', shared_origin: true }, answers: { 'GET /api/v1/identities': { items: [] } } });
    expect(shown('.requested-origin').textContent).toBe('https://ann.github.io');
    expect(shown('#github-pages-owner').textContent).toContain('GitHub user ann');
    expect(text()).toContain('Every app on that address can use this device');
  });
});

it('shows what a device says about itself as text, never as part of the page', async () => {
  const bad = '<img src=x onerror=alert(1)>';
  const { text } = await start({ request: { device: { name: bad, kind: bad }, descriptions: [bad], audiences: [{ name: bad, description: bad, actions: [] }] } });
  expect(text().split(bad).length - 1).toBeGreaterThanOrEqual(5);
  expect(document.querySelector('#main img')).toBeNull();
});

it('says when nothing caps what the device may spend', async () => {
  await start({ request: { grants: [{ actions: ['a:b'], limits: { spend_usd_per_month: 5 } }, { actions: ['c:d'] }], descriptions: ['one', 'two'] } });
  expect(shown('#no-spending-limit').textContent).toContain('Item 2 above sets none');
  await start({ request: { grants: [{ actions: ['a:b'], limits: { spend_usd_per_month: 0 } }] } });
  expect(shown('#no-spending-limit')).toBeNull();
});

it('asks for the readiness again when a confirmation runs out', async () => {
  const until = Date.now() + 2 * MINUTE;
  const { server } = await start({ answers: { [READINESS]: { ...READY, confirmation: { status: 'confirmed', confirmed_until: until } } } });
  await appears('#readiness-done');
  const asked = server.sent(READINESS).length;
  await vi.advanceTimersByTimeAsync(MINUTE);
  expect(server.sent(READINESS)).toHaveLength(asked);
  await vi.advanceTimersByTimeAsync(MINUTE + 1000);
  expect(server.sent(READINESS)).toHaveLength(asked + 1);
});

// @vitest-environment jsdom
// The consent page: who may be answered, what the answer holds, and where the browser may go next.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, openPage, press, refuse, type, shown } from '../../test-utils/page.js';

afterEach(closePage);

const AUTHORIZE = 'POST /oauth/authorize';
const SITE = 'GET /api/v1/audiences/hashbin.org';
const CLIENT = 'GET /oauth/client';
const BACK = 'https://hashbin.org/callback';
const site = { name: 'hashbin.org', redirect_uris: [BACK] };
const app = { client_name: 'Helper', redirect_uris: ['http://127.0.0.1/cb', 'https://helper.example/cb'], scopes: { 'credentials:read': 'Read credentials' }, default_scopes: ['credentials:read'] };
const CONFIRMED = { status: 'confirmed', gates: [] };

/** Open the consent page with a request, as local account ann unless `local` says otherwise. */
async function start({ request = {}, answers, local = 'ann', until = '#allow' } = {}) {
  const query = new URLSearchParams({ client_id: 'hashbin.org', redirect_uri: BACK, state: 's1', scope: 'openid', ...request });
  const page = openPage({ at: `/authorize.html?${query}`, answers: {
    'GET /api/public/config': { audience: 'devicebasedauth.org', local: true }, 'GET /api/v1/whoami': { account: 'ann' }, 'GET /api/v1/account': { account: 'ann', created_at: 0, balance_microdollars: 9000 },
    'GET /api/v1/session/confirmation': CONFIRMED, [SITE]: site, [AUTHORIZE]: { redirect: `${BACK}?code=c` }, ...answers
  } });
  if (local) localStorage.setItem('dba-local-user', local);
  await import('./authorize.js');
  await vi.waitFor(() => expect(document.querySelector(until)).toBeTruthy());
  return page;
}
const asApp = (request = {}, answers = {}) => ({ request: { client_id: 'dbamcp_1', redirect_uri: 'https://helper.example/cb', scope: 'credentials:read', ...request }, answers: { [CLIENT]: app, ...answers } });
const allowed = () => vi.waitFor(() => expect(shown('#allow').hidden).toBe(false));
const goes = (address, to) => vi.waitFor(() => expect(address.assign.mock.calls).toEqual([[to]]));

describe('signing in to a site', () => {
  it('sends the request back with the answer, and goes where the server says', async () => {
    const { server, address } = await start();
    expect(shown('#shared-account').textContent).toBe('ann');
    press('#allow');
    await goes(address, `${BACK}?code=c`);
    expect(server.sent(AUTHORIZE).map(call => call.body)).toEqual([expect.objectContaining({ client_id: 'hashbin.org', redirect_uri: BACK, state: 's1', scope: 'openid', approve: true })]);
  });

  it('remembers the account for this site only when it was let in', async () => {
    const used = () => JSON.parse(localStorage.getItem('dba-accounts-here') ?? '[]').map(a => [a.account, Object.keys(a.sites)]);
    const first = await start();
    press('#deny');
    await goes(first.address, `${BACK}?code=c`);
    expect(first.server.sent(AUTHORIZE)[0].body.approve).toBe(false);
    expect(used()).toEqual([]);
    const second = await start();
    press('#allow');
    await goes(second.address, `${BACK}?code=c`);
    expect(used()).toEqual([['ann', ['hashbin.org']]]);
  });

  it('decides once, however often the button is pressed', async () => {
    const { server } = await start({ answers: { [AUTHORIZE]: new Promise(() => {}) } });
    press('#allow');
    expect(() => press('#allow')).toThrow('cannot be pressed');
    expect(() => press('#deny')).toThrow('cannot be pressed');
    await vi.waitFor(() => expect(server.sent(AUTHORIZE)).toHaveLength(1));
  });

  it('can be tried again after a refusal', async () => {
    const { text, address } = await start({ answers: { [AUTHORIZE]: refuse(503, 'unavailable') } });
    press('#allow');
    await vi.waitFor(() => expect(text()).toContain('Refused: unavailable'));
    expect(shown('#allow').disabled).toBe(false);
    expect(address.assign).not.toHaveBeenCalled();
  });

  it('waits for a gate, and asks again until it has answered', async () => {
    let approved = false;
    const gate_request = { id: 'gr_1', number: 42, retry_after: 2, entries: [{ on_timeout: 'deny', timeout_s: 120 }] };
    const { server, address } = await start({ answers: { [AUTHORIZE]: () => (approved ? { redirect: `${BACK}?code=c` } : { pending: true, gate_request }) } });
    press('#allow');
    await vi.waitFor(() => expect(shown('#gate-number')?.textContent).toBe('42'));
    expect(shown('#sign-in-gate').textContent).toContain('denied if nobody answers within 2 minutes');
    expect(address.assign).not.toHaveBeenCalled();
    approved = true;
    await vi.advanceTimersByTimeAsync(2000);
    await goes(address, `${BACK}?code=c`);
    expect(server.sent(AUTHORIZE).every(call => call.body.approve === true)).toBe(true);
  });

  it('times its round trips once when a rule asks for them', async () => {
    let nonce = 0;
    const answers = { [AUTHORIZE]: ({ body }) => (body.rtt_nonce ? { redirect: `${BACK}?code=c` } : refuse(401, 'use_rtt_nonce', { rtt_nonce: 'n0', rtt: { samples_left: 3 } })), 'POST /api/v1/rtt': () => ({ nonce: `n${++nonce}` }) };
    const { server, address } = await start({ answers });
    press('#allow');
    await goes(address, `${BACK}?code=c`);
    expect(server.sent('POST /api/v1/rtt').map(call => call.body.nonce)).toEqual(['n0', 'n1']);
    const [first, second] = server.sent(AUTHORIZE).map(call => call.body);
    expect(second).toMatchObject({ rtt_nonce: 'n2', rtt_key: first.rtt_key });
  });

  it('asks for a confirmation first with prompt=login', async () => {
    let confirmation = { status: 'sign_in_again', max_age_minutes: 10, gates: [] };
    await start({ request: { prompt: 'login' }, answers: { 'GET /api/v1/session/confirmation': () => confirmation } });
    await vi.waitFor(() => expect(shown('#readiness')).toBeTruthy());
    expect(() => press('#allow')).toThrow('cannot be pressed');
    confirmation = CONFIRMED;
    window.dispatchEvent(new Event('focus'));
    await allowed();
  });
});

describe('where the browser may go', () => {
  it.each(['javascript:alert(1)', 'data:text/html,x', 'myapp://cb'])('does not follow %s, whatever the server says', async redirect => {
    const { address, text } = await start({ answers: { [AUTHORIZE]: { redirect } } });
    press('#allow');
    await vi.waitFor(() => expect(text()).toContain('return address is not a web address'));
    expect(address.assign).not.toHaveBeenCalled();
  });

  it.each([
    ['a site, for an address it did not register', { request: { redirect_uri: 'https://evil.example/' } }, 'is not registered for hashbin.org'],
    ['an app, for an address it did not register', asApp({ redirect_uri: 'https://helper.example.evil.example/cb' }), 'is not one this app registered'],
    ['an app, for another path on this computer', asApp({ redirect_uri: 'http://127.0.0.1:5000/other' }), 'is not one this app registered'],
    ['an unknown site', { answers: { [SITE]: refuse(404, 'not_found') } }, 'Unknown site “hashbin.org”'],
    ['a request without an address', { request: { redirect_uri: '' } }, 'missing its client_id or redirect_uri']
  ])('offers nothing to %s', async (_who, options, said) => {
    const { text, server } = await start({ ...options, until: '#authorize-root .notice.error' });
    expect(text()).toContain(said);
    expect(shown('#allow')).toBeNull();
    expect(server.sent(AUTHORIZE)).toEqual([]);
  });

  it('takes an app on this computer at any port', async () => {
    await start(asApp({ redirect_uri: 'http://127.0.0.1:5000/cb' }));
    expect(shown('#return-origin').textContent).toBe('http://127.0.0.1:5000');
  });
});

describe('which account', () => {
  const another = { 'GET /api/v1/whoami': refuse(403, 'account_mismatch', { account: 'ann' }), 'GET /.well-known/openid-configuration': { issuer: 'https://devicebasedauth.org' } };

  it('lets only the account the site names answer, and can go back without one', async () => {
    const { server, address } = await start({ request: { sub: 'bob' }, answers: another, until: '#other-account-signed-in' });
    expect(server.sent('GET /api/v1/whoami')[0].headers['DBA-Account']).toBe('bob');
    expect(shown('#allow')).toBeNull();
    press('#go-back');
    await goes(address, `${BACK}?error=access_denied&iss=https%3A%2F%2Fdevicebasedauth.org&state=s1`);
    expect(server.sent(AUTHORIZE)).toEqual([]);
  });

  it('shows a suggested account as the site’s word, and only when it could be one', async () => {
    await start({ request: { login_hint: 'bob' } });
    expect(shown('#suggested-account').textContent).toMatch(/hashbin\.org expected account bob, and you are signed in as ann/);
    await start({ request: { login_hint: '<b>call us</b>' } });
    expect(shown('#suggested-account')).toBeNull();
  });

  it('asks a visitor to sign in first', async () => {
    await start({ local: null, until: '#local-sign-in' });
    expect(shown('#allow')).toBeNull();
    press('#local-sign-in button');
    await vi.waitFor(() => expect(shown('#allow')).toBeTruthy());
  });
});

describe('an app that asks to use the account', () => {
  const connector = { site: 'hashbin.org', namespace: 'paste', actions: { read: 'Read', create: 'Create' }, default_actions: ['read'], others: [{ site: 'cronly.org', default_actions: { read: 'Read jobs' } }] };
  const connects = (answers = {}) => asApp({ scope: 'paste:read' }, { [CLIENT]: { ...app, connector }, [AUTHORIZE]: ({ body }) => (body.only_if_granted ? {} : { redirect: 'https://helper.example/cb?code=c' }), ...answers });
  const answer = server => server.sent(AUTHORIZE).map(call => call.body).find(body => !body.only_if_granted);

  it('needs a recent confirmation before it can be allowed', async () => {
    const { server, address } = await start(asApp({}, { 'GET /api/v1/session/confirmation': { status: 'sign_in_again', max_age_minutes: 10, gates: [] } }));
    await vi.waitFor(() => expect(shown('#readiness')).toBeTruthy());
    expect(() => press('#allow')).toThrow('cannot be pressed');
    press('#deny');
    await vi.waitFor(() => expect(address.assign).toHaveBeenCalled());
    expect(server.sent(AUTHORIZE)[0].body.approve).toBe(false);
  });

  it('says when it asks for a permission that does not exist', async () => {
    const { text } = await start(asApp({ scope: 'credentials:read everything:write' }));
    expect(shown('#app-scopes').textContent).toContain('everything:write — unknown permission');
    expect(text()).toContain('will be refused');
  });

  it('goes back when the server refuses its scope, even one an earlier consent might have covered', async () => {
    const refusal = 'https://helper.example/cb?error=invalid_scope';
    const { address } = await start(connects({ [AUTHORIZE]: { redirect: refusal, denied: 'invalid_scope' } }));
    expect(address.assign).not.toHaveBeenCalled();
    await allowed();
    press('#allow');
    await goes(address, refusal);
  });

  it('shows Claude’s auto-connect setup as what it is, from any site’s connector', async () => {
    const claude = { ...app, client_name: 'Claude', known: { id: 'claude', vendor: 'Anthropic', consent: 'It will use this site.' }, scopes: { ...app.scopes, 'ema_issuer:manage': 'Register your organization' } };
    const asks = { scope: 'ema_issuer:manage', resource: 'https://hashbin.org/mcp' };
    const { server, address, text } = await start(asApp(asks, { [CLIENT]: { ...claude, connector }, [AUTHORIZE]: { redirect: 'https://helper.example/cb?code=c' } }));
    expect(text()).toContain('set up auto-connect for your Claude organization, from its hashbin.org connector');
    expect(shown('#app-scopes').textContent).toBe('ema_issuer:manage — Register your organization');
    for (const connecting of ['#connector-note', '#connector-others', '#connector-limits', '#data-destination']) expect(shown(connecting)).toBeNull();
    await allowed();
    press('#allow');
    await goes(address, 'https://helper.example/cb?code=c');
    // Never answered from an earlier consent.
    expect(server.sent(AUTHORIZE).map(call => call.body)).toEqual([expect.objectContaining({ ...asks, approve: true })]);
    expect(server.sent(AUTHORIZE)[0].body).not.toHaveProperty('only_if_granted');
    const other = await start(asApp(asks, { [CLIENT]: { ...app, connector } }));
    expect(other.text()).toContain('will be refused');
  });

  it('leaves out the sign-in scopes some apps add, which are no permissions', async () => {
    const { text } = await start(connects());
    const named = shown('#app-scopes').textContent;
    const added = await start({ ...connects(), request: { ...connects().request, scope: 'openid profile email paste:read offline_access' } });
    expect(shown('#app-scopes').textContent).toBe(named);
    expect(text() + added.text()).not.toContain('will be refused');
  });

  it('connects at once when the owner allowed it before', async () => {
    const { address } = await start({ ...connects({ [AUTHORIZE]: { redirect: 'https://helper.example/cb?code=again' } }), until: '#authorize-root .notice.info' });
    await goes(address, 'https://helper.example/cb?code=again');
    expect(shown('#allow')).toBeNull();
  });

  it('sends the monthly limits, and other sites only when ticked', async () => {
    const { server, address } = await start(connects());
    await allowed();
    type('[name="limit-hashbin.org"]', '2.50');
    press('#allow');
    await goes(address, 'https://helper.example/cb?code=c');
    expect(answer(server)).toMatchObject({ approve: true, also: [], budgets: { 'hashbin.org': 2.5 } });
  });

  describe('registering apps', () => {
    const registers = { ...connector, namespace: 'hashbin', actions: { ...connector.actions, 'apps:register': 'Register new apps' } };
    const asks = (answers = {}) => { const base = connects({ [CLIENT]: { ...app, connector: registers }, ...answers }); return { ...base, request: { ...base.request, scope: 'hashbin:apps:register' } }; };
    const field = '[name="app-websites"]'; const accept = '[name="app-websites-shared"]';

    it('asks where only when it is asked for, and sends the websites named', async () => {
      await start(connects());
      expect(shown(field)).toBeNull();
      const { server, address, text } = await start(asks());
      await allowed();
      type(field, 'https://you.example/todo/');
      press('#allow');
      await vi.waitFor(() => expect(text()).toContain('Write https://you.example instead'));
      type(field, 'https://you.example/\nhttps://you.github.io');
      press('#allow');
      await vi.waitFor(() => expect(text()).toContain('https://you.github.io is shared'));
      type(accept, true);
      press('#allow');
      await goes(address, 'https://helper.example/cb?code=c');
      expect(answer(server)).toMatchObject({ approve: true, app_websites: ['https://you.example', 'https://you.github.io'], app_websites_shared: true });
    });

    it('starts from the websites it has, and leaves them out when blank', async () => {
      const granted = { consent_required: true, budgets: {}, app_websites: ['https://you.example'], app_websites_shared: true };
      const { server, address } = await start(asks({ [AUTHORIZE]: ({ body }) => body.only_if_granted ? granted : { redirect: 'https://helper.example/cb?code=c' } }));
      expect([shown(field).value, shown(accept).checked]).toEqual(['https://you.example', true]);
      await allowed();
      type(field, '');
      press('#allow');
      await goes(address, 'https://helper.example/cb?code=c');
      expect(answer(server)).not.toHaveProperty('app_websites');
    });
  });

  it('tells no limit from a limit it could not read', async () => {
    // The server answered that there is no limit yet: blank means none.
    const known = await start(connects());
    await allowed();
    type('[name=also]', true); type('[name="limit-cronly.org"]', '1');
    press('#allow');
    await vi.waitFor(() => expect(answer(known.server)).toMatchObject({ also: ['cronly.org'], budgets: { 'hashbin.org': null, 'cronly.org': 1 } }));
    // It could not say: nothing is sent, so a limit that is there stays.
    const unknown = await start(connects({ [AUTHORIZE]: ({ body }) => (body.only_if_granted ? refuse(503, 'unavailable') : { redirect: 'https://helper.example/cb' }) }));
    await allowed();
    press('#allow');
    await vi.waitFor(() => expect(answer(unknown.server)?.budgets).toEqual({}));
  });

  it('does not send a limit that is not an amount', async () => {
    const { server, text } = await start(connects());
    await allowed();
    type('[name="limit-hashbin.org"]', '-1');
    press('#allow');
    await vi.waitFor(() => expect(text()).toContain('must be dollars and cents'));
    expect(answer(server)).toBeUndefined();
    expect(shown('#allow').disabled).toBe(false);
  });
});

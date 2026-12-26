// @vitest-environment jsdom
// Reporting a refused consent: the offer is beside the error, and a report says what was asked for in
// our own words only. Everything an app, a site or a person named here says “planted”.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { closePage, openPage, press, refuse, shown } from '../../test-utils/page.js';

const REPORTS = '/vendor/subetha-reports/reports.js';
const AUTHORIZE = 'POST /oauth/authorize';
const CLIENT = 'GET /oauth/client';
const NUMBER = 'R-7K2M9QX4TB1C';
const RETURN = 'https://planted-app.example/planted-return';
const OFFER = '#authorize-root .notice.error .report-offer button';
const takesReports = { problem_reports: { topic: '@example/app-reports', key: { kty: 'EC', crv: 'P-256', x: 'x', y: 'y' }, days: 14 } };
const app = {
  client_name: 'Planted app', redirect_uris: [RETURN], scopes: { 'credentials:read': 'Read credentials' }, default_scopes: ['credentials:read'],
  known: { id: 'chatgpt', vendor: 'OpenAI', consent: 'It will use this site.' },
  connector: { site: 'planted-site.example', namespace: 'planted', third_party: true, actions: { 'plantedreports:read': 'Read planted reports' }, default_actions: ['plantedreports:read'] }
};
const REQUEST = {
  client_id: 'https://planted-app.example/planted-client.json', redirect_uri: RETURN, response_type: 'code', resource: 'https://planted-site.example/mcp',
  scope: 'openid email offline_access planted:plantedreports:read planted:plantedreports:delete',
  state: 'planted-state', nonce: 'planted-nonce', code_challenge: 'planted-challenge', code_challenge_method: 'S256', login_hint: 'planted-person'
};

afterEach(() => { closePage(); vi.doUnmock(REPORTS); });

/** The consent page with reports on, unless `config` says otherwise; `sent` gets each report the person agrees to. */
async function open({ request = {}, answers = {}, config = takesReports, until = '#allow' } = {}) {
  const sent = [];
  const page = openPage({ at: `/authorize.html?${new URLSearchParams({ ...REQUEST, ...request })}#planted-fragment`, answers: {
    'GET /api/public/config': { audience: 'devicebasedauth.org', local: true, ...config }, 'GET /api/v1/whoami': { account: 'acct_PLANTED0' },
    'GET /api/v1/account': { account: 'acct_PLANTED0', created_at: 0, balance_microdollars: 9000 }, 'GET /api/v1/session/confirmation': { status: 'confirmed', gates: [] },
    [CLIENT]: app, [AUTHORIZE]: refuse(400, 'invalid_scope', { error: 'scope may only list planted-site.example actions: plantedreports:read' }), ...answers
  } });
  localStorage.setItem('dba-local-user', 'planted-owner');
  // jsdom has no modal dialogs: this one is agreed to at once. frontend/tests/problem-reports.spec.js uses the real one.
  vi.doMock(REPORTS, async original => ({ ...await original(), offerReport: () => {}, openReportDialog: async reporter => { sent.push(reporter.build()); return NUMBER; } }));
  await import('./problem-reports.js');
  await import('./authorize.js');
  await vi.waitFor(() => expect(shown(until)).toBeTruthy());
  return { ...page, sent };
}
/** Press Allow once the page has seen that the person confirmed. */
const allow = () => vi.waitFor(() => press('#allow'));
const offers = () => document.querySelectorAll('.report-offer button').length;

describe('a refused consent', () => {
  it('can be reported beside the error, and the number stays there', async () => {
    const { sent, text } = await open({ until: OFFER });
    await allow();
    await vi.waitFor(() => expect(text()).toContain('may only list'));
    // The offer moves to the newest error: one is enough.
    await vi.waitFor(() => expect(shown(OFFER)?.closest('.notice').textContent).toContain('may only list'));
    expect(offers()).toBe(1);
    press(OFFER);
    await vi.waitFor(() => expect(text()).toContain(`The number is ${NUMBER}`));
    expect(offers()).toBe(0);
    expect(sent).toHaveLength(1);
  });

  it('says which kind of request it was, and nothing an app, a site or a person named', async () => {
    const { sent, text } = await open({ until: OFFER });
    await allow();
    await vi.waitFor(() => expect(shown(OFFER)?.closest('.notice').textContent).toContain('may only list'));
    press(OFFER);
    await vi.waitFor(() => expect(text()).toContain(NUMBER));
    const [{ report, text: whole }] = sent;
    expect(report.steps.find(step => step.what === 'asked for consent').detail).toEqual({
      app: 'chatgpt', target: 'a registered site', dba_scopes: 'openid, email, offline_access', other_scopes: 2, dba_scopes_not_offered: 'none', other_scopes_not_offered: 1
    });
    expect(report.requests).toContainEqual(expect.objectContaining({ method: 'POST', path: '/oauth/authorize', status: 400, code: 'invalid_scope' }));
    expect(report.errors).toContainEqual(expect.objectContaining({ message: 'HTTP 400 invalid_scope' }));
    expect(report.page).toBe('/authorize');
    expect(whole).not.toMatch(/planted/i);
  });

  it('is not offered for an answer, or by a server that takes no reports', async () => {
    const allowed = { request: { scope: 'planted:plantedreports:read' } };
    const answered = await open({ ...allowed, answers: { [AUTHORIZE]: refuse(402, 'insufficient_balance') } });
    await allow();
    await vi.waitFor(() => expect(answered.text()).toContain('Refused: insufficient_balance'));
    expect(offers()).toBe(0);
    const { text } = await open({ config: { problem_reports: null } });
    await allow();
    await vi.waitFor(() => expect(text()).toContain('may only list'));
    expect(offers()).toBe(0);
  });

  it.each([
    ['an app that is not registered', { answers: { [CLIENT]: refuse(404, 'invalid_client') } }],
    ['an app’s wrong return address', { request: { redirect_uri: 'https://planted-other.example/' } }],
    ['a site that is not registered', { request: { client_id: 'planted.example' }, answers: { 'GET /api/v1/audiences/planted.example': refuse(404, 'not_found') } }],
    ['a site’s wrong return address', { request: { client_id: 'planted.example' }, answers: { 'GET /api/v1/audiences/planted.example': { name: 'planted.example', redirect_uris: [] } } }]
  ])('can be reported for %s', async (_what, options) => {
    const { sent, text } = await open({ ...options, until: OFFER });
    press(OFFER);
    await vi.waitFor(() => expect(text()).toContain(NUMBER));
    expect(sent[0].text).not.toMatch(/planted/i);
  });
});

it('tells the kinds of request apart, and names DBA’s own scopes without a colon', async () => {
  vi.resetModules();
  const { connectReports } = await import('./report-offer.js');
  const { noteAppRequest, noteSiteRequest } = await import('./consent-report.js');
  const noted = [];
  connectReports({ note: (_what, facts) => noted.push(facts), beside: () => null });
  const scopes = { 'credentials:read': 'Read credentials' };
  noteAppRequest({ scopes }, ['credentials:read', 'planted:write'], ['planted:write']);
  noteAppRequest({ scopes, connector: { gateway: true } }, [], []);
  noteAppRequest({ scopes, known: { id: 'claude' }, connector: { site: 'hashbin.org' } }, ['ema_issuer:manage'], ['ema_issuer:manage']);
  noteSiteRequest({ first_party: true }, ['openid', 'planted']);
  noteSiteRequest({ name: 'planted.example' }, ['openid']);
  expect(noted).toEqual([
    { app: 'not known here', target: 'devicebasedauth.org', dba_scopes: 'credentials.read', other_scopes: 1, dba_scopes_not_offered: 'none', other_scopes_not_offered: 1 },
    expect.objectContaining({ target: 'the gateway', dba_scopes: 'none', other_scopes: 0 }),
    expect.objectContaining({ app: 'claude', target: 'a built-in site', dba_scopes: 'ema_issuer.manage', dba_scopes_not_offered: 'ema_issuer.manage' }),
    expect.objectContaining({ app: 'none', target: 'a built-in site', dba_scopes: 'openid', other_scopes: 1 }),
    expect.objectContaining({ target: 'a registered site' })
  ]);
});

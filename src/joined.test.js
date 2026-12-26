import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN, meter, runAlarms, setFunds, funds } from '../test-utils/env.js';
import { joinedSummary } from '../test-utils/joined.js';
import { verifyCredential } from '../packages/verify/src/credential.js';
import { jwks } from './services/issuer.js';
import { joinedGrants, joinedToken, cleanSummary, fetchJoinedSummary } from './services/joined.js';
import { siteDiscovery } from './services/site-discovery.js';
import { FIRST_PARTY, LEDGER_AUDIENCE } from './services/first-party.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price, floorPrice } from './utils/pricing.js';

let env, fetcher;
beforeEach(async () => {
  fetcher = vi.fn(async url => Response.json(joinedSummary(new URL(url).hostname)));
  env = await testEnv({ JOINED_FETCH: fetcher });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1000000 } });
});
afterEach(() => vi.restoreAllMocks());
const enable = (sites = ['hashbin.org', 'cronly.org', 'subetha.us']) => call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites } });
const read = (query = '') => call(env, 'GET', `/api/v1/joined${query}`, { auth: 'alice' });
const storage = () => env.ACCOUNTS.objects.get('alice').storage;

describe('joined balances (B11 J2/J3)', () => {
  it('uses the tally service binding for production discovery and the signed summary', async () => {
    const consent = await enable([LEDGER_AUDIENCE.name]);
    const record = await storage().get(`cred:${consent.body.cid}`);
    const requests = [];
    const TALLY = { fetch: vi.fn(async request => {
      requests.push(request);
      return Response.json(new URL(request.url).pathname === '/.well-known/dba-site.json'
        ? { name: LEDGER_AUDIENCE.name, summary_url: LEDGER_AUDIENCE.summary_url, service_tokens: ['joined-view'] }
        : joinedSummary(LEDGER_AUDIENCE.name));
    }) };
    const result = await fetchJoinedSummary({ ...env, ENVIRONMENT: 'production', JOINED_FETCH: undefined, JOINED_DISCOVERY_FETCH: undefined, TALLY }, 'alice', record, LEDGER_AUDIENCE, Date.now());
    expect(result).toMatchObject({ joined: true, site: LEDGER_AUDIENCE.name });
    expect(requests.map(r => new URL(r.url).pathname)).toEqual(['/.well-known/dba-site.json', '/v1/dba/summary']);
    expect(requests[0].headers.has('Authorization')).toBe(false);
    expect(requests[1].headers.get('Authorization')).toMatch(/^Bearer /);
  });

  it('joins tally only with explicit consent and one read-only five-minute grant', async () => {
    const ledger = 'tally.devicebasedauth.org';
    expect((await read()).body.sites.find(s => s.site === ledger)).toMatchObject({ joined: false, reason: 'consent_required' });
    expect((await enable(['hashbin.org', 'cronly.org', 'subetha.us', ledger])).status).toBe(200);
    const result = await read('?fresh=1');
    expect(result.body.sites.find(s => s.site === ledger)).toMatchObject({ joined: true, links: { dashboard: `https://${ledger}/`, deposit: `https://${ledger}/` } });
    const [url, init] = fetcher.mock.calls.find(([url]) => new URL(url).hostname === ledger);
    expect(new URL(url).pathname).toBe('/v1/dba/summary');
    const { payload } = await verifyCredential(init.headers.Authorization.slice(7), { jwks: jwks(env), issuer: ORIGIN, audience: ledger, typ: 'access' });
    expect(payload.grants).toEqual([{ actions: ['tally:account:read'] }]);
    expect(payload.svc).toBe('joined-view');
    expect(payload.exp - payload.iat).toBeLessThanOrEqual(300);
    expect(FIRST_PARTY.some(s => s.namespace === 'tally')).toBe(false);
  });

  it('keeps real-stack account/deposit links local and preserves production links elsewhere', async () => {
    env.LOCAL_JOINED_ORIGINS = JSON.stringify({ 'hashbin.org': 'http://localhost:18871', 'cronly.org': 'http://localhost:18872', 'subetha.us': 'http://localhost:18873' });
    const summary = joinedSummary('hashbin.org');
    expect(cleanSummary(summary, 'hashbin.org', env).links).toEqual({ dashboard: 'http://localhost:18871/account#dba', deposit: 'http://localhost:18871/deposit.html' });
    expect(cleanSummary(summary, 'hashbin.org', { ...env, ENVIRONMENT: 'production' }).links.dashboard).toBe('https://hashbin.org/account#dba');
    const off = await read();
    expect(off.body.sites.find(site => site.site === 'hashbin.org').link_url).toBe('http://localhost:18871/account#dba');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('issues a visible, paid service record with no device or private key and single-site 5m tokens', async () => {
    const consent = await enable();
    expect(consent.status).toBe(200); expect(consent.body.cost_microdollars).toBe(price('issue'));
    const record = await storage().get(`cred:${consent.body.cid}`);
    expect(record).toMatchObject({ kind: 'service', purpose: 'joined-view' });
    expect(record).not.toHaveProperty('jws'); expect(record).not.toHaveProperty('jkt');
    expect((await call(env, 'GET', '/api/v1/devices', { auth: 'alice' })).body.items).toEqual([]);
    const result = await read(); expect(result.status).toBe(200); expect(result.body.sites.filter(s => s.joined)).toHaveLength(4);
    for (const [url, options] of fetcher.mock.calls) {
      expect(options.redirect).toBe('manual');
      const token = options.headers.Authorization.slice(7);
      const { payload } = await verifyCredential(token, { jwks: jwks(env), issuer: ORIGIN, audience: new URL(url).hostname, typ: 'access' });
      expect(payload.aud).toEqual([new URL(url).hostname]); expect(payload.exp - payload.iat).toBeLessThanOrEqual(300);
      expect(payload.svc).toBe('joined-view'); expect(payload.device.kind).toBe('service'); expect(payload.cnf).toBeUndefined();
      expect(payload.grants.flatMap(g => g.actions).every(a => a.endsWith(':read'))).toBe(true);
    }
    expect(JSON.stringify(result.body)).not.toContain('Bearer');
  });

  it('caches for 60 seconds, fresh bypasses, and reads are charged once at the minimum floor', async () => {
    await enable();
    const first = await read(); const second = await read();
    expect(first.body.cached).toBe(false); expect(second.body.cached).toBe(true); expect(fetcher).toHaveBeenCalledTimes(3);
    expect(second.body.cost_microdollars).toBe(price('joined_read')); expect(price('joined_read')).toBe(floorPrice('joined_read'));
    await read('?fresh=1'); expect(fetcher).toHaveBeenCalledTimes(6);
    expect(first.headers.get('X-Cost-Microdollars')).toBe(String(price('joined_read')));
    expect(first.body.total_balance_microdollars).toBe(first.body.sites.filter(s => s.joined).reduce((n, s) => n + s.balance_microdollars, 0));
  });

  it('isolates unlinked sites, network failures and malformed summaries with stale fallback', async () => {
    await enable(); await read();
    fetcher.mockImplementation(async url => {
      const site = new URL(url).hostname;
      if (site === 'hashbin.org') return Response.json({ code: 'account_not_linked' }, { status: 403 });
      if (site === 'cronly.org') throw new Error('unavailable');
      return Response.json({ ...joinedSummary(site), balance_microdollars: 1.1 });
    });
    const result = await read('?fresh=1'); expect(result.status).toBe(200);
    expect(result.body.sites[1]).toMatchObject({ joined: false, reason: 'account_not_linked' });
    expect(result.body.sites[2]).toMatchObject({ joined: true, stale: true });
    expect(result.body.errors).toEqual(expect.arrayContaining([{ site: 'cronly.org', code: 'upstream_error' }, { site: 'subetha.us', code: 'invalid_summary' }]));
  });

  it('caches failed refresh attempts so polling cannot multiply paid sibling reads', async () => {
    await enable(); await read();
    fetcher.mockRejectedValue(new Error('down'));
    const stale = await read('?fresh=1'); expect(stale.body.errors).toHaveLength(3);
    fetcher.mockClear();
    const cached = await read(); expect(cached.body.cached).toBe(true); expect(cached.body.errors).toHaveLength(3);
    expect(cached.body.sites[1].stale).toBe(true); expect(fetcher).not.toHaveBeenCalled();
    expect(cached.body.sites[1]).not.toHaveProperty('last_error');
  });

  it('bounds a sibling timeout to three seconds and keeps other summaries', async () => {
    await enable();
    fetcher.mockImplementation(async (url, init) => {
      if (new URL(url).hostname === 'hashbin.org') return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
      return Response.json(joinedSummary(new URL(url).hostname));
    });
    const result = await read();
    expect(result.status).toBe(200);
    expect(result.body.errors).toContainEqual({ site: 'hashbin.org', code: 'upstream_timeout' });
    expect(result.body.sites.filter(s => s.joined)).toHaveLength(3);
  });

  it('requires deployed service opt-in before issuance or sending any bearer token', async () => {
    env.JOINED_STUBS = 'false';
    const summaryFetch = fetcher; delete env.JOINED_FETCH;
    const discovery = vi.fn(async () => Response.json({ name: 'hashbin.org', summary_url: 'https://hashbin.org/api/dba/summary' }));
    env.JOINED_DISCOVERY_FETCH = discovery;
    const refused = await enable(['hashbin.org']); expect(refused.body.code).toBe('service_not_enabled');
    expect((await storage().list({ prefix: 'cred:' })).size).toBe(0);
    discovery.mockImplementation(async () => Response.json(siteDiscovery(FIRST_PARTY.find(s => s.name === 'hashbin.org'))));
    expect((await enable(['hashbin.org'])).status).toBe(200);
    env.JOINED_FETCH = summaryFetch; env.ENVIRONMENT = 'production';
    discovery.mockImplementation(async () => Response.json({ name: 'hashbin.org' }));
    const result = await env.ACCOUNTS.objects.get('alice').op_joined_read({}, Date.now()); expect(result.errors).toContainEqual({ site: 'hashbin.org', code: 'service_not_enabled' });
    expect(summaryFetch).not.toHaveBeenCalled();
  });

  it('accepts a sibling that advertises the origin this instance is configured to call, and no other', async () => {
    env.JOINED_STUBS = 'false'; delete env.JOINED_FETCH;
    const advertise = origin => { env.JOINED_DISCOVERY_FETCH = async () => Response.json({ name: 'cronly.org', summary_url: `${origin}/api/dba/summary`, service_tokens: ['joined-view'] }); };
    const code = async () => (await enable(['cronly.org'])).body.code;
    advertise('https://jobs.example');
    expect(await code()).toBe('service_not_enabled');
    env.SIBLING_ORIGINS = JSON.stringify({ 'cronly.org': 'https://jobs.example' });
    expect((await enable(['cronly.org'])).status).toBe(200);
    advertise('https://cronly.org');
    expect((await enable(['cronly.org'])).status).toBe(200);
    advertise('https://other.example');
    expect(await code()).toBe('service_not_enabled');
    env.LOCAL_JOINED_ORIGINS = JSON.stringify({ 'hashbin.org': 'http://localhost:18871', 'cronly.org': 'http://localhost:18872', 'subetha.us': 'http://localhost:18873' });
    advertise('http://localhost:18872');
    expect((await enable(['cronly.org'])).status).toBe(200);
    advertise('http://localhost:18871');
    expect(await code()).toBe('service_not_enabled');
  });

  it('rejects discovery and summary redirects without forwarding bearer tokens', async () => {
    env.JOINED_STUBS = 'false'; delete env.JOINED_FETCH;
    env.JOINED_DISCOVERY_FETCH = vi.fn(async () => Response.redirect('https://other.example/discovery', 302));
    expect((await enable(['hashbin.org'])).body.code).toBe('service_not_enabled');
    expect(env.JOINED_DISCOVERY_FETCH).toHaveBeenCalledWith('https://hashbin.org/.well-known/dba-site.json', expect.objectContaining({ redirect: 'manual' }));
    expect(fetcher).not.toHaveBeenCalled();
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => Response.json(siteDiscovery(FIRST_PARTY.find(s => s.name === 'hashbin.org'))));
    expect((await enable(['hashbin.org'])).status).toBe(200);
    env.JOINED_FETCH = fetcher; env.ENVIRONMENT = 'production';
    fetcher.mockImplementation(async () => Response.json({}, { status: 302, headers: { Location: 'https://other.example/summary' } }));
    expect((await env.ACCOUNTS.objects.get('alice').op_joined_read({}, Date.now())).errors).toContainEqual({ site: 'hashbin.org', code: 'upstream_error' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith('https://hashbin.org/api/dba/summary', expect.objectContaining({ redirect: 'manual' }));
  });

  it('reports an unreachable or failing site as an outage, not a missing opt-in', async () => {
    env.JOINED_STUBS = 'false'; delete env.JOINED_FETCH;
    env.JOINED_DISCOVERY_FETCH = vi.fn(async () => { throw new TypeError('connection refused'); });
    const down = await enable(['hashbin.org']); expect(down.status).toBe(503); expect(down.body.code).toBe('site_unavailable');
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => new Response('busy', { status: 503 }));
    expect((await enable(['hashbin.org'])).body.code).toBe('site_unavailable');
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => Response.json(siteDiscovery(FIRST_PARTY.find(s => s.name === 'hashbin.org'))));
    expect((await enable(['hashbin.org'])).status).toBe(200);
    env.JOINED_FETCH = fetcher; env.ENVIRONMENT = 'production';
    env.JOINED_DISCOVERY_FETCH.mockImplementation(async () => { throw new TypeError('connection refused'); });
    expect((await env.ACCOUNTS.objects.get('alice').op_joined_read({ fresh: true }, Date.now())).errors).toContainEqual({ site: 'hashbin.org', code: 'upstream_error' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('refuses unknown, duplicate, empty and non-first-party sites and any widening of service actions', async () => {
    for (const sites of [[], ['evil.example'], ['hashbin.org', 'hashbin.org'], ['devicebasedauth.org']]) expect((await enable(sites)).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
    const audiences = Object.fromEntries(FIRST_PARTY.map(s => [s.name, { ...s, first_party: true, accept_access_tokens: true }]));
    audiences['hashbin.org'].catalog = audiences['hashbin.org'].catalog.filter(e => !e.service);
    expect(() => joinedGrants(['hashbin.org'], audiences)).toThrow();
    const enabled = await enable(['hashbin.org']);
    const record = await storage().get(`cred:${enabled.body.cid}`);
    record.grants = [{ actions: ['hashbin:*'] }];
    await expect(joinedToken(env, 'alice', record, 'hashbin.org')).rejects.toThrow();
  });

  it('MCP joined_balances uses the separate scope and propagates fresh correctly', async () => {
    await enable(); await read(); fetcher.mockClear();
    const secret = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['joined:read'] } })).body.secret;
    const ask = fresh => call(env, 'POST', '/mcp', { auth: `ApiKey ${secret}`, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'joined_balances', arguments: { fresh } } } });
    const response = await ask(true); expect(response.status).toBe(200);
    expect(response.body.result.isError).toBe(false);
    expect(JSON.parse(response.body.result.content[0].text).cost_microdollars).toBe(price('joined_read'));
    expect(fetcher).toHaveBeenCalledTimes(3);
    await ask(false); expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('requires dashboard consent and recent re-verification, with a separate joined read scope', async () => {
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['account:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/joined', { auth: `ApiKey ${key}` })).status).toBe(403);
    expect((await call(env, 'POST', '/api/v1/joined', { auth: `ApiKey ${key}`, body: { sites: ['hashbin.org'] } })).status).toBe(403);
    const device = await newDevice(); const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:session'] }] })).approve.body.credential;
    const headers = await device.headers('POST', '/api/v1/joined', credential);
    const challenge = await call(env, 'POST', '/api/v1/joined', { headers, body: { sites: ['hashbin.org'] } });
    const result = challenge.body.code === 'use_dpop_nonce' ? await call(env, 'POST', '/api/v1/joined', { headers: await device.headers('POST', '/api/v1/joined', credential, challenge.body.dpop_nonce), body: { sites: ['hashbin.org'] } }) : challenge;
    expect(result.body.code).toBe('reverification_required');
  });

  it('dry runs neither issue nor fetch; insufficient funds do no upstream work', async () => {
    await enable();
    fetcher.mockClear();
    expect((await read('?dry_run=1')).body.price_microdollars).toBe(price('joined_read'));
    expect(fetcher).not.toHaveBeenCalled();
    await setFunds(env, 'alice', 0);
    expect((await read()).status).toBe(402); expect(fetcher).not.toHaveBeenCalled();
    expect((await enable()).status).toBe(402);
  });

  it('revokes the previous status when changing or disabling consent, including generic revocation', async () => {
    const first = await enable(['hashbin.org']); const old = await storage().get(`cred:${first.body.cid}`);
    const second = await enable(['cronly.org']);
    expect((await storage().get(`cred:${old.cid}`)).revoked_at).toBeTruthy();
    expect((await storage().get(`cred:${second.body.cid}`)).revoked_at).toBeUndefined();
    await call(env, 'DELETE', '/api/v1/joined', { auth: 'alice' });
    expect((await storage().get(`cred:${second.body.cid}`)).revoked_at).toBeTruthy();
    fetcher.mockClear(); expect((await read()).body.state).toBe('off'); expect(fetcher).not.toHaveBeenCalled();
    const third = await enable();
    await call(env, 'DELETE', `/api/v1/credentials/${third.body.cid}`, { auth: 'alice' });
    expect((await read()).body.state).toBe('paused');
  });

  it('renews at two-thirds while recently read and paid; idle, expired and unfunded services pause', async () => {
    const start = Date.now(); const { body } = await enable(); const object = env.ACCOUNTS.objects.get('alice');
    const now = start + 21 * 86400000;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    await runAlarms(env);
    const record = await storage().get(`cred:${body.cid}`);
    expect(record.version).toBe(2); expect(record.exp * 1000).toBeGreaterThan(now + 29 * 86400000);
    vi.spyOn(Date, 'now').mockReturnValue(now + 31 * 86400000);
    await object.renewJoined(Date.now());
    expect((await storage().get('joined')).cache).toEqual({});
    expect((await read()).body.state).toBe('paused');
  });

  it('meters hourly cache-only alerts once per low-balance crossing and stops when unfunded', async () => {
    await enable(); await read();
    const object = env.ACCOUNTS.objects.get('alice'); const alert = vi.spyOn(object, 'alert').mockResolvedValue();
    const saved = await call(env, 'PATCH', '/api/v1/joined', { auth: 'alice', body: { thresholds: { 'hashbin.org': 2000000 } } });
    expect(saved.status).toBe(200);
    const before = await funds(env, 'alice'); const now = Date.now() + 3600001;
    vi.spyOn(Date, 'now').mockReturnValue(now);
    fetcher.mockClear(); await object.alarm();
    expect(fetcher).not.toHaveBeenCalled(); expect(alert).toHaveBeenCalledTimes(1);
    expect(await funds(env, 'alice')).toBe(before - price('joined_read'));
    vi.spyOn(Date, 'now').mockReturnValue(now + 3600001); await object.alarm(); expect(alert).toHaveBeenCalledTimes(1);
    await setFunds(env, 'alice', 0);
    vi.spyOn(Date, 'now').mockReturnValue(now + 7200002); await object.alarm();
    expect((await storage().get('joined')).alerts_paused).toBe(true);
    expect((await storage().get('joined')).next_alert_at).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('does not fan out concurrent cache reads more than once', async () => {
    await enable();
    await Promise.all([read(), read(), read()]);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it('fits prepaid issuance and joined-read operation counts on a month boundary', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 0, 31));
    const m = meter(env); m.reset(); const enabled = await enable(); expect(enabled.status).toBe(200);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.issue.rowWrites);
    const now = Date.now(); vi.spyOn(Date, 'now').mockReturnValue(now);
    await read(); vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 1, 1));
    m.reset(); const result = await read('?fresh=1'); expect(result.status).toBe(200);
    expect(m.read().doRequests).toBeLessThanOrEqual(OPERATIONS.joined_read.doRequests);
    expect(m.read().rowWrites).toBeLessThanOrEqual(OPERATIONS.joined_read.rowWrites);
  });
});

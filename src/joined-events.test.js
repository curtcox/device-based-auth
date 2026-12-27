import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { testEnv, call, ORIGIN, runAlarms } from '../test-utils/env.js';
import { joinedSummary } from '../test-utils/joined.js';
import { verifyCredential } from '../packages/verify/src/credential.js';
import { jwks } from './services/issuer.js';
import { eventConsent, EVENT_SOURCES } from './services/joined-events.js';
import { SITE_EVENT_TYPES } from '../packages/verify/src/site-events.js';
import { price } from './utils/pricing.js';

let env; let fetcher; let now; const realNow = Date.now;
beforeEach(async () => {
  now = Date.UTC(2026, 10, 30, 12); Date.now = () => now;
  fetcher = vi.fn(async url => Response.json(joinedSummary(new URL(url).hostname)));
  env = await testEnv({ JOINED_FETCH: fetcher });
  for (const who of ['alice', 'operator', 'mallory']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; vi.restoreAllMocks(); });

const consent = { topic: '@me/events', sources: { 'cronly.org': ['run.failed', 'run.finished'], 'hashbin.org': ['content.expiring'] }, budget_microdollars_per_month: 500_000 };
const storage = () => env.ACCOUNTS.objects.get('alice').storage;
const join = async () => {
  await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
  await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
};
const enable = (body = consent) => call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body });
const siteKey = async (who = 'operator') => (await call(env, 'POST', '/api/v1/keys', { auth: who, body: { scopes: ['events:issue'] } })).body.secret;
const token = (key, body) => call(env, 'POST', '/api/v1/joined/event-token', { auth: `ApiKey ${key}`, body });

describe('site event consent (B11 J7)', () => {
  it('accepts DBA link lifecycle types with only subetha linked, never notifying DBA itself', async () => {
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    const sources = { 'devicebasedauth.org': ['google.link_failed', 'google.link_limited'] };
    const enabled = await enable({ ...consent, sources });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    expect(enabled.body.sources).toEqual(sources);
    expect((await storage().list({ prefix: 'evpush:' })).size).toBe(0);
    const available = (await call(env, 'GET', '/api/v1/joined/events', { auth: 'alice' })).body.available;
    expect(available['devicebasedauth.org'].filter(type => !type.endsWith('.event'))).toHaveLength(8);
    expect(() => eventConsent({ ...consent, sources: { 'google.com': ['google.link_failed'] } })).toThrow();
    expect(() => eventConsent({ ...consent, sources: { 'cronly.org': ['google.link_failed'] } })).toThrow();
    // The audience-owner endpoint stays reserved for siblings; nobody impersonates DBA there.
    expect((await token(await siteKey(), { account: 'alice', source: 'devicebasedauth.org' })).body.code).toBe('invalid_source');
  });

  it('validates topic, sources, types and budget to a canonical record', () => {
    expect(eventConsent({ ...consent, sources: { 'cronly.org': ['run.finished', 'run.failed'] } }).sources).toEqual({ 'cronly.org': ['run.finished', 'run.failed'] });
    for (const bad of [{ topic: '@me/*' }, { topic: 'events' }, { topic: '@Bad/x' }, { sources: {} }, { sources: { 'evil.example': ['balance.low'] } },
      { sources: { 'cronly.org': ['content.published'] } }, { sources: { 'cronly.org': ['transfer.completed'] } }, { sources: { 'cronly.org': ['run.failed', 'run.failed'] } },
      { budget_microdollars_per_month: 0 }, { budget_microdollars_per_month: 1234 }, { budget_microdollars_per_month: 200_000_000 }]) expect(() => eventConsent({ ...consent, ...bad })).toThrow();
    // Every source type is a spec type, and none is the reserved transfer type or DBA's own protocol.
    for (const types of Object.values(EVENT_SOURCES)) for (const type of types) { expect(SITE_EVENT_TYPES).toContain(type); expect(['transfer.completed', 'credential.revoked']).not.toContain(type); }
  });

  it('needs the joined view with every source and subetha linked and shown', async () => {
    expect((await enable()).body.code).toBe('joined_required');
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['cronly.org', 'subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    expect((await enable()).body.code).toBe('source_not_linked');
    fetcher.mockImplementation(async url => new URL(url).hostname === 'subetha.us' ? Response.json({ code: 'account_not_linked' }, { status: 403 }) : Response.json(joinedSummary(new URL(url).hostname)));
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    expect((await enable()).body.code).toBe('source_not_linked');
  });

  it('issues a paid keyless service record publishing to one topic within its budget', async () => {
    await join();
    const enabled = await enable();
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    expect(enabled.body).toMatchObject({ state: 'active', topic: '@alice/events', cost_microdollars: price('issue'), budget_microdollars_per_month: 500_000 });
    expect(enabled.body.sources).toEqual({ 'hashbin.org': ['content.expiring'], 'cronly.org': ['run.finished', 'run.failed'] });
    const record = await storage().get(`cred:${enabled.body.cid}`);
    expect(record).toMatchObject({ kind: 'service', purpose: 'events', aud: ['subetha.us'], grants: [{ actions: ['subetha:publish'], resources: ['@alice/events'], limits: { spend_usd_per_month: 0.5 } }] });
    expect(record).not.toHaveProperty('jkt');
    expect((await call(env, 'GET', '/api/v1/devices', { auth: 'alice' })).body.items).toEqual([]);
    expect((await call(env, 'GET', '/api/v1/joined/events', { auth: 'alice' })).body).toMatchObject({ state: 'active', topic: '@alice/events', last_token_at: null, token_price_microdollars: price('event_token') });
    // A change replaces (and revokes) the previous record.
    const changed = await enable({ ...consent, topic: '@me/alerts' });
    expect((await storage().get(`cred:${enabled.body.cid}`)).revoked_at).toBe(now);
    expect((await storage().get('events')).cid).toBe(changed.body.cid);
    expect(changed.body.topic).toBe('@alice/alerts');
    // A secret topic is used as given; "@me/" needs a subetha handle to resolve.
    expect((await enable({ ...consent, topic: 't_abcdefghijklmnopqrstuvwxyz' })).body.topic).toBe('t_abcdefghijklmnopqrstuvwxyz');
    fetcher.mockImplementation(async url => Response.json({ ...joinedSummary(new URL(url).hostname), handle: null }));
    await call(env, 'GET', '/api/v1/joined?fresh=1', { auth: 'alice' });
    expect((await enable()).body.code).toBe('handle_required');
  });
});

describe('site event publish tokens (B11 J7)', () => {
  it('lets the source site\'s audience owner trade its key for a 5-minute single-topic token', async () => {
    await join(); await enable();
    const key = await siteKey();
    const got = await token(key, { account: 'alice', source: 'cronly.org' });
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.body).toMatchObject({ topic: '@alice/events', types: ['run.finished', 'run.failed'], cost_microdollars: price('event_token') });
    const { payload } = await verifyCredential(got.body.token, { jwks: jwks(env), issuer: ORIGIN, audience: 'subetha.us', typ: 'access' });
    expect(payload).toMatchObject({ acct: 'alice', aud: ['subetha.us'], svc: 'events', device: { name: 'cronly.org events', kind: 'service' }, grants: [{ actions: ['subetha:publish'], resources: ['@alice/events'] }] });
    expect(payload.exp - payload.iat).toBe(300); expect(payload.cnf).toBeUndefined();
    expect(got.body.expires_at).toBe(payload.exp);
    // Charged to the site, not the consenting account; the use is recorded once a day.
    const operator = (await call(env, 'GET', '/api/v1/account', { auth: 'operator' })).body;
    expect(operator.month?.by_kind?.event_token ?? operator.spent_month_microdollars).toBeTruthy();
    expect((await storage().get('events')).last_token_at).toBe(now);
  });

  it('refuses other callers, sources, accounts and stopped consent, never minting a token', async () => {
    await join(); await enable();
    const key = await siteKey();
    expect((await token(await siteKey('mallory'), { account: 'alice', source: 'cronly.org' })).status).toBe(403);
    const plain = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { scopes: ['authorize'] } })).body.secret;
    expect((await token(plain, { account: 'alice', source: 'cronly.org' })).status).toBe(403);
    expect((await token(key, { account: 'alice', source: 'subetha.us' })).body.code).toBe('source_not_allowed');
    expect((await token(key, { account: 'alice', source: 'devicebasedauth.org' })).body.code).toBe('invalid_source');
    expect((await token(key, { account: '../alice', source: 'cronly.org' })).status).toBe(400);
    expect((await token(key, { account: 'bob', source: 'cronly.org' })).body.code).toBe('events_paused');
    await call(env, 'DELETE', '/api/v1/joined/events', { auth: 'alice' });
    expect((await token(key, { account: 'alice', source: 'cronly.org' })).body.code).toBe('events_paused');
    expect((await call(env, 'GET', '/api/v1/joined/events', { auth: 'alice' })).body.state).toBe('off');
  });

  it('stops when the owner revokes the record from the credentials page, and lapses when unused', async () => {
    await join();
    const { cid } = (await enable()).body;
    const key = await siteKey();
    await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' });
    expect((await token(key, { account: 'alice', source: 'cronly.org' })).body.code).toBe('events_paused');
    const again = (await enable()).body;
    // Renewed at two-thirds of its life while used (or new) within 30 days.
    await token(key, { account: 'alice', source: 'cronly.org' });
    now += 21 * 86400000; await runAlarms(env);
    expect((await storage().get(`cred:${again.cid}`)).version).toBe(2);
    // Not asked for since: the next due renewal is skipped and the record lapses.
    now += 21 * 86400000; await runAlarms(env);
    expect((await storage().get(`cred:${again.cid}`)).version).toBe(2);
    now += 10 * 86400000;
    expect((await call(env, 'GET', '/api/v1/joined/events', { auth: 'alice' })).body.state).toBe('paused');
    expect((await token(key, { account: 'alice', source: 'cronly.org' })).body.code).toBe('events_paused');
  });

  it('quotes the token price with dry_run', async () => {
    const key = await siteKey();
    const quote = await call(env, 'POST', '/api/v1/joined/event-token?dry_run=1', { auth: `ApiKey ${key}`, body: {} });
    expect(quote.body).toMatchObject({ dry_run: true, operation: 'event_token', price_microdollars: price('event_token') });
  });
});

describe('site event consent notices to source sites (B11 J7)', () => {
  it('tells each changed source by signed webhook from the alarm, retries, and sends the latest only', async () => {
    const sent = []; let up = false;
    env.WEBHOOK_FETCH = async (url, init) => { sent.push({ url, body: init.body }); return new Response(null, { status: up ? 204 : 503 }); };
    for (const site of ['cronly.org', 'hashbin.org']) await call(env, 'PATCH', `/api/v1/audiences/${site}`, { auth: 'operator', body: { revocation_webhook: `https://${site}/api/dba/events` } });
    await join();
    await enable();
    expect(sent).toHaveLength(0); // never while the owner waits
    await runAlarms(env);
    expect(sent.map(s => s.url).sort()).toEqual(['https://cronly.org/api/dba/events', 'https://hashbin.org/api/dba/events']);
    // A change before delivery replaces the pending notice: hashbin drops out, cronly narrows.
    await enable({ ...consent, sources: { 'cronly.org': ['run.failed'] } });
    up = true; now += 60_000; sent.length = 0; await runAlarms(env);
    const { verifyEvent } = await import('../packages/verify/src/events.js');
    const got = Object.fromEntries(await Promise.all(sent.map(async s => [new URL(s.url).hostname, (await verifyEvent(s.body, { jwks: jwks(env), issuer: ORIGIN, audience: new URL(s.url).hostname })).payload])));
    expect(got['cronly.org']).toMatchObject({ type: 'events.consent', account: 'alice', types: ['run.failed'] });
    expect(got['hashbin.org']).toMatchObject({ type: 'events.consent', account: 'alice', types: [] });
    expect(got['cronly.org'].version).toBe(now - 60_000);
    expect((await storage().list({ prefix: 'evpush:' })).size).toBe(0);
    sent.length = 0;
    await call(env, 'DELETE', '/api/v1/joined/events', { auth: 'alice' });
    await runAlarms(env);
    expect(sent.map(s => new URL(s.url).hostname)).toEqual(['cronly.org']);
  });

  it('gives up after the webhook attempts and skips sources with no webhook', async () => {
    const sent = [];
    env.WEBHOOK_FETCH = async url => { sent.push(url); return new Response(null, { status: 500 }); };
    await call(env, 'PATCH', '/api/v1/audiences/cronly.org', { auth: 'operator', body: { revocation_webhook: 'https://cronly.org/api/dba/events' } });
    await join(); await enable();
    for (const wait of [0, 60_000, 600_000, 3_600_000]) { now += wait; await runAlarms(env); }
    expect(sent.filter(url => url.includes('cronly.org'))).toHaveLength(4);
    expect(sent.some(url => url.includes('hashbin.org'))).toBe(false);
    expect((await storage().list({ prefix: 'evpush:' })).size).toBe(0);
  });
});

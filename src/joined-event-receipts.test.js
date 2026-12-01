import { readFileSync } from 'node:fs';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import { testEnv, call } from '../test-utils/env.js';
import { joinedSummary } from '../test-utils/joined.js';
import { signSiteEvent } from '../packages/verify/src/site-events.js';
import { issuerSigner } from '../packages/verify/src/issuer.js';
import { price } from './utils/pricing.js';

// The published TEST-ONLY conformance key stands in for each site's own event key.
const fixture = JSON.parse(readFileSync(new URL('../spec/vectors/credentials.json', import.meta.url)));
const siteKeys = { keys: fixture.jwks.keys };

let env; let now; let summaries; let jwksFetches; const realNow = Date.now;
beforeEach(async () => {
  now = Date.UTC(2026, 11, 1, 12); Date.now = () => now;
  summaries = 0; jwksFetches = 0;
  env = await testEnv({ JOINED_FETCH: vi.fn(async url => {
    const u = new URL(url);
    if (u.pathname === '/.well-known/jwks.json') { jwksFetches++; return Response.json(siteKeys); }
    summaries++; return Response.json(joinedSummary(u.hostname));
  }) });
  for (const who of ['alice', 'operator', 'mallory']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; vi.restoreAllMocks(); });

const sign = async (claims = {}) => signSiteEvent({ iss: 'https://cronly.org', acct: 'alice', jti: 'evt_1', iat: Math.floor(now / 1000), type: 'balance.deposited', data: { balance_microdollars: 5 }, ...claims },
  await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk }));
const siteKey = async (who = 'operator') => (await call(env, 'POST', '/api/v1/keys', { auth: who, body: { scopes: ['events:issue'] } })).body.secret;
const receipt = (key, event) => call(env, 'POST', '/api/v1/joined/event-receipt', { auth: `ApiKey ${key}`, body: { event } });
const read = () => call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
const setup = async (sources = { 'cronly.org': ['balance.deposited', 'run.failed'] }) => {
  await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
  await read();
  const enabled = await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/events', sources, budget_microdollars_per_month: 100_000 } });
  expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
};

describe('site event receipts invalidate the joined cache (B11 J7)', () => {
  it('verifies a consented account event and makes only that site refetch, once per event id', async () => {
    await setup();
    const key = await siteKey();
    expect((await read()).body.cached).toBe(true);
    const event = await sign();
    const got = await receipt(key, event);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    expect(got.body).toMatchObject({ invalidated: true, duplicate: false, cost_microdollars: price('event_receipt') });
    const before = summaries;
    const after = await read();
    expect(after.body.cached).toBe(false);
    expect(summaries - before).toBe(1); // cronly only; hashbin and subetha stay cached
    // A replay of the same event (or a retry) applies nothing and is still charged.
    expect((await receipt(key, event)).body).toMatchObject({ invalidated: false, duplicate: true, cost_microdollars: price('event_receipt') });
    expect((await read()).body.cached).toBe(true);
    // Keys are fetched once and cached.
    expect(jwksFetches).toBe(1);
  });

  it('refuses forged, stale, foreign, non-account and unconsented events', async () => {
    await setup();
    const key = await siteKey();
    const event = await sign();
    const tampered = event.slice(0, -4) + (event.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    expect((await receipt(key, tampered)).body).toMatchObject({ code: 'invalid_event' });
    expect((await receipt(key, 'not.a.jws')).body.code).toBe('invalid_event');
    expect((await receipt(key, await sign({ iss: 'https://evil.example' }))).body.code).toBe('invalid_event');
    expect((await receipt(key, await sign({ iat: Math.floor(now / 1000) - 601 }))).body).toMatchObject({ code: 'invalid_event', reason: 'stale_event' });
    expect((await receipt(key, await sign({ type: 'run.failed' }))).status).toBe(422);
    expect((await receipt(key, await sign({ type: 'balance.low', jti: 'evt_2' }))).body.code).toBe('source_not_allowed');
    expect((await receipt(key, await sign({ iss: 'https://hashbin.org' }))).body.code).toBe('source_not_allowed');
    expect((await receipt(key, await sign({ acct: 'bob' }))).body.code).toBe('events_paused');
    // Only the source site's audience owner may send its receipts.
    expect((await receipt(await siteKey('mallory'), event)).status).toBe(403);
    const plain = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { scopes: ['authorize'] } })).body.secret;
    expect((await receipt(plain, event)).status).toBe(403);
    expect((await read()).body.cached).toBe(true);
  });

  it('stops applying when the owner stops events, and bounds receipts per window', async () => {
    await setup();
    const key = await siteKey();
    for (let i = 0; i < 32; i++) expect((await receipt(key, await sign({ jti: `evt_${i}` }))).status).toBe(200);
    expect((await receipt(key, await sign({ jti: 'evt_x' }))).status).toBe(429);
    now += 661000;
    expect((await receipt(key, await sign({ jti: 'evt_x' }))).status).toBe(200);
    expect((await env.ACCOUNTS.objects.get('alice').storage.get('joined')).receipts).toHaveLength(1);
    await call(env, 'DELETE', '/api/v1/joined/events', { auth: 'alice' });
    expect((await receipt(key, await sign({ jti: 'evt_y' }))).body.code).toBe('events_paused');
  });

  it('quotes the receipt price with dry_run', async () => {
    const quote = await call(env, 'POST', '/api/v1/joined/event-receipt?dry_run=1', { auth: `ApiKey ${await siteKey()}`, body: {} });
    expect(quote.body).toMatchObject({ dry_run: true, operation: 'event_receipt', price_microdollars: price('event_receipt') });
  });
});

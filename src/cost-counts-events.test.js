import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { testEnv, call, meter, settleTally } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { price, floorPrice } from './utils/pricing.js';
import { joinedSummary } from '../test-utils/joined.js';
import { signSiteEvent } from '../packages/verify/src/site-events.js';
import { issuerSigner } from '../packages/verify/src/issuer.js';

// Site-event operations (STATUS B11 J7) measured against their counted worst case, as in
// src/cost-counts.test.js, whose harness this repeats.
const DAY = 86400000;
let env; let m; const realNow = Date.now; let t;
beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12); Date.now = () => t;
  env = await testEnv(); m = meter(env);
  for (const who of ['alice', 'operator']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; vi.restoreAllMocks(); });

async function measured(op) {
  await op();
  t += DAY; await settleTally(env); m.reset();
  const result = await op();
  return { ...m.read(), result };
}

describe.each([15, 31])('site event costs match the code (starting January %i)', day => {
  beforeEach(() => { t = Date.UTC(2026, 0, day, 12); });
  const within = (op, got) => {
    expect(got.doRequests, `${op} DO requests: ${got.ops.join(' ')}`).toBeLessThanOrEqual(OPERATIONS[op].doRequests);
    expect(got.rowWrites, `${op} rows written`).toBeLessThanOrEqual(OPERATIONS[op].rowWrites);
  };

  it('site events: consent fits issue, and a publish token fits event_token (B11 J7)', async () => {
    env.JOINED_FETCH = async url => Response.json(joinedSummary(new URL(url).hostname));
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    m.reset();
    const enabled = await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/events', sources: { 'cronly.org': ['run.failed'] }, budget_microdollars_per_month: 1_000_000 } });
    expect(enabled.status, JSON.stringify(enabled.body)).toBe(200);
    within('issue', m.read());
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { scopes: ['events:issue'] } })).body.secret;
    const got = await measured(() => call(env, 'POST', '/api/v1/joined/event-token', { auth: `ApiKey ${key}`, body: { account: 'alice', source: 'cronly.org' } }));
    expect(got.result.status, JSON.stringify(got.result.body)).toBe(200);
    within('event_token', got);
  });

  it('a site-event receipt fits event_receipt, including the cache rewrite (B11 J7)', async () => {
    const fixture = JSON.parse(readFileSync(new URL('../spec/vectors/credentials.json', import.meta.url)));
    env.JOINED_FETCH = async url => new URL(url).pathname === '/.well-known/jwks.json' ? Response.json(fixture.jwks) : Response.json(joinedSummary(new URL(url).hostname));
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/events', sources: { 'cronly.org': ['balance.low'] }, budget_microdollars_per_month: 1_000_000 } });
    const key = (await call(env, 'POST', '/api/v1/keys', { auth: 'operator', body: { scopes: ['events:issue'] } })).body.secret;
    const signer = await issuerSigner({ kid: fixture.jwks.keys[0].kid, jwk: fixture.test_only_issuer_private_jwk });
    let n = 0;
    const got = await measured(async () => call(env, 'POST', '/api/v1/joined/event-receipt', { auth: `ApiKey ${key}`,
      body: { event: await signSiteEvent({ iss: 'https://cronly.org', acct: 'alice', jti: `evt_${n++}`, iat: Math.floor(t / 1000), type: 'balance.low', data: {} }, signer) } }));
    expect(got.result.body, JSON.stringify(got.result.body)).toMatchObject({ invalidated: true });
    within('event_receipt', got);
  });

  it('provider events prepay staging, two failed deliveries and cleanup, including rollover (B17)', async () => {
    const warmAt = t; t -= DAY;
    let calls = 0;
    env.JOINED_FETCH = async (url, init) => {
      if (init?.method === 'POST') { calls++; return new Response(null, { status: 503 }); }
      return Response.json(joinedSummary(new URL(url).hostname));
    };
    await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['subetha.us'] } });
    await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
    await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/events', sources: { 'devicebasedauth.org': ['google.link_failed'] }, budget_microdollars_per_month: 100_000 } });
    // Flush the setup's joined_read aggregate before warming the event family's own day.
    t = warmAt;
    const object = env.ACCOUNTS.get('alice');
    const queue = () => object.tx(tx => object.queueLinkEvent(tx, { id: 'lnk_0123456789ABCDEF', provider: 'google' }, 'link_failed', { status: 'needs_attention', reason: 'exchange_refused' }, t));
    await queue();
    await object.deliverLinkEvents(t + 1000); await object.deliverLinkEvents(t + 61_000);
    t += DAY; await settleTally(env); m.reset(); calls = 0;
    const queued = await queue();
    expect(queued.cost_microdollars).toBe(price('provider_event'));
    await object.deliverLinkEvents(t + 1000); await object.deliverLinkEvents(t + 61_000);
    expect(calls).toBe(2);
    const got = m.read();
    // Alarm dispatch itself is two DO requests; the current day's aggregate is flushed later.
    within('provider_event', { ...got, doRequests: got.doRequests + 2, rowWrites: got.rowWrites + 1 });
    expect(price('provider_event')).toBe(floorPrice('provider_event'));
  });

});

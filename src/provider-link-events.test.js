import { beforeEach, afterEach, describe, expect, it } from 'vitest';
import { testEnv, call, runAlarms, meter, ORIGIN, setFunds } from '../test-utils/env.js';
import { joinedSummary } from '../test-utils/joined.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { verifySiteEvent } from '../packages/verify/src/site-events.js';
import { verifyCredential } from '../packages/verify/src/credential.js';
import { jwks } from './services/issuer.js';
import { price, floorPrice } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { LINK_EVENT_OUTBOX, LINK_EVENT_MAX_AGE_MS, LINK_EVENT_MAX_PENDING } from './durable-objects/account/link-events.js';

const DAY = 86400000;
const google = { provider: 'google', name: 'Private vendor name', target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', region: 'us-central1' } };
const allTypes = ['anthropic', 'openai', 'microsoft', 'google'].flatMap(p => [`${p}.link_failed`, `${p}.link_limited`]);
let env; let sts; let t; let deliveries; let answer; const realNow = Date.now;
const storage = () => env.ACCOUNTS.get('alice').storage;
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const pending = async () => [...(await storage().list({ prefix: LINK_EVENT_OUTBOX })).values()];
const token = id => call(env, 'POST', `/api/v1/links/${id}/token`, { auth: 'alice', body: { operation: 'vertex' } });
const verify = id => call(env, 'POST', `/api/v1/links/${id}/verify`, { auth: 'alice' });
const consent = (types = allTypes, topic = '@me/link_events') => call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic, sources: { 'devicebasedauth.org': types }, budget_microdollars_per_month: 100_000 } });
const cap = (id, value) => call(env, 'PATCH', `/api/v1/links/${id}`, { auth: 'alice', body: { monthly_cap_microdollars: value } });
const tick = async (ms = 1000) => { t += ms; await runAlarms(env); };
const generate = id => call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body: { link: id, model: 'gemini-2.5-flash', contents: [], generationConfig: { maxOutputTokens: 10 } } });

beforeEach(async () => {
  t = Date.UTC(2026, 0, 31, 12); Date.now = () => t;
  deliveries = []; answer = 204;
  env = await testEnv({ PROVIDER_FLAGS: '{"anthropic_wif":true,"openai_wif":true}', JOINED_FETCH: async (url, init) => {
    if (init?.method === 'POST') { deliveries.push({ url: String(url), ...init }); return new Response(null, { status: answer }); }
    return Response.json(joinedSummary(new URL(url).hostname));
  } });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  env.PROVIDER_FETCH = combineFetchers(async url => String(url).includes('/publishers/google/') ? Response.json({ candidates: [] }) : null, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['subetha.us'] } });
  await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
  expect((await consent()).status).toBe(200);
});
afterEach(() => { Date.now = realNow; });

async function link(input = google, limit) {
  const made = await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...input, monthly_cap_microdollars: limit } });
  expect(made.status).toBe(200);
  const row = made.body;
  sts.rules.push({ provider: row.provider, exact: row.setup.subject, ...(row.provider === 'microsoft' ? { tenant: input.target.tenant_id, client_id: input.target.client_id } : {}) });
  expect((await verify(row.id)).body.verified).toBe(true);
  return row;
}

async function decoded(delivery) {
  return (await verifySiteEvent(delivery.body, { jwks: jwks(env), issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload;
}

describe('provider link lifecycle events (B17 VX2)', () => {
  it.each([401, 403])('observes broker HTTP %i without exposing vendor text and stops using a failed link', async status => {
    const made = await link();
    env.PROVIDER_FETCH = combineFetchers(async url => String(url).includes('/publishers/google/') ? Response.json({ error: { message: 'private prompt or vendor detail' } }, { status }) : null, sts.fetcher);
    const before = await balance(); const m = meter(env);
    expect((await generate(made.id)).status).toBe(502);
    const counts = m.read();
    expect(counts.doRequests).toBeLessThanOrEqual(OPERATIONS.broker_fee.doRequests);
    expect(counts.rowWrites).toBeLessThanOrEqual(OPERATIONS.broker_fee.rowWrites + OPERATIONS.provider_event.rowWrites);
    expect(await balance()).toBe(before - price('broker_fee') - price('provider_event'));
    expect((await pending())[0].data).toMatchObject({ reason: 'authorization_refused', status: 'needs_attention' });
    expect(JSON.stringify(await pending())).not.toContain('private prompt');
    const after = await balance();
    expect((await generate(made.id)).body.code).toBe('link_not_live');
    expect(await balance()).toBe(after);
  });

  it('reports vendor 429 separately from DBA caps, coalesces retries and re-arms after success', async () => {
    const made = await link(); let status = 429;
    env.PROVIDER_FETCH = combineFetchers(async url => String(url).includes('/publishers/google/') ? Response.json({}, { status, headers: { 'Retry-After': '120' } }) : null, sts.fetcher);
    const result = await generate(made.id);
    expect(result.status).toBe(429);
    expect(result.headers.get('Retry-After')).toBe('120');
    expect(result.headers.get('DBA-Event-Cost-Microdollars')).toBe(String(price('provider_event')));
    expect((await pending())[0].data).toMatchObject({ status: 'at_limit', reason: 'vendor_429', vendor_status: 429, retry_after_s: 120 });
    expect((await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'alice' })).body).toMatchObject({ status: 'at_limit', limit_reason: 'vendor_429', monthly_cap_microdollars: null });
    await generate(made.id);
    expect(await pending()).toHaveLength(1);
    status = 200; expect((await generate(made.id)).status).toBe(200);
    expect((await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'alice' })).body.status).toBe('live');
    status = 429; await generate(made.id);
    expect(await pending()).toHaveLength(2);
    t += 121_000; await generate(made.id);
    expect(await pending()).toHaveLength(3);
  });

  it.each(['verify', 'delete'])('ignores a delayed broker failure after %s', async action => {
    const made = await link(); const entered = Promise.withResolvers(); const release = Promise.withResolvers();
    env.PROVIDER_FETCH = combineFetchers(async url => {
      if (!String(url).includes('/publishers/google/')) return null;
      entered.resolve(); await release.promise;
      return Response.json({ error: {} }, { status: 401 });
    }, sts.fetcher);
    const request = generate(made.id); await entered.promise;
    if (action === 'verify') await verify(made.id); // Same clock tick: generations, not timestamps.
    else await call(env, 'DELETE', `/api/v1/links/${made.id}`, { auth: 'alice' });
    release.resolve();
    expect((await request).status).toBe(502);
    expect(await pending()).toHaveLength(0);
    if (action === 'verify') expect((await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'alice' })).body.status).toBe('live');
  });

  it('does not release or charge for an older token generation when verification overlaps exchange', async () => {
    const made = await link(); t += 2 * 3600000;
    const entered = Promise.withResolvers(); const release = Promise.withResolvers(); let first = true;
    env.PROVIDER_FETCH = async (url, init) => {
      if (String(url) === 'https://sts.googleapis.com/v1/token' && first) { first = false; entered.resolve(); await release.promise; }
      return sts.fetcher(url, init);
    };
    const request = token(made.id); await entered.promise;
    expect((await verify(made.id)).body.verified).toBe(true);
    const before = await balance(); release.resolve();
    expect(await request).toMatchObject({ status: 409, body: { code: 'link_changed' } });
    expect(await balance()).toBe(before);
    expect((await token(made.id)).status).toBe(200);
  });

  it.each([
    google,
    { provider: 'microsoft', name: 'Azure', target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } },
    { provider: 'anthropic', name: 'Claude', target: { organization_id: 'org_private', federation_rule_id: 'fdrl_test1234' } },
    { provider: 'openai', name: 'OpenAI', target: { identity_provider_id: 'idp_private', service_account_id: 'svc_private' } }
  ])('prepares a minimal signed $provider failure event and one-topic publish token', async input => {
    const made = await link(input);
    sts.rules.length = 0;
    const before = await balance();
    const failed = await verify(made.id);
    expect(failed.body).toMatchObject({ status: 'needs_attention', event_cost_microdollars: price('provider_event'), cost_microdollars: price('provider_event') });
    expect(await balance()).toBe(before - price('provider_event'));
    expect(await pending()).toHaveLength(1);
    expect(deliveries).toHaveLength(0);
    await tick();
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]).toMatchObject({ url: 'https://subetha.us/@alice/link_events', method: 'POST', redirect: 'manual' });
    const event = await decoded(deliveries[0]);
    expect(event).toMatchObject({ acct: 'alice', type: `${input.provider}.link_failed`, data: { link: made.id, provider: input.provider, status: 'needs_attention', reason: 'verification_failed', charged_microdollars: price('provider_event') } });
    expect(Object.keys(event.data).sort()).toEqual(['charged_microdollars', 'link', 'observed_at', 'provider', 'reason', 'status']);
    expect(deliveries[0].headers['Idempotency-Key']).toBe(event.jti);
    const access = deliveries[0].headers.Authorization.slice('Bearer '.length);
    const { payload } = await verifyCredential(access, { jwks: jwks(env), issuer: ORIGIN, audience: 'subetha.us', typ: 'access', now: Math.floor(t / 1000) });
    expect(payload).toMatchObject({ acct: 'alice', svc: 'events', grants: [{ actions: ['subetha:publish'], resources: ['@alice/link_events'], limits: { spend_usd_per_month: 0.1 } }] });
    expect(await pending()).toHaveLength(0);
    expect(price('provider_event')).toBe(floorPrice('provider_event'));
  });

  it('coalesces repeated failures, re-arms on recovery and reports an unsafe weekly probe', async () => {
    const made = await link();
    sts.rules.length = 0;
    await verify(made.id); await verify(made.id);
    expect(await pending()).toHaveLength(1);
    sts.rules.push({ provider: 'google', exact: made.setup.subject });
    await verify(made.id);
    t += 2 * 3600000; sts.rules.length = 0;
    const failed = await token(made.id);
    expect(failed).toMatchObject({ status: 502, body: { code: 'link_exchange_failed', event_cost_microdollars: price('provider_event') } });
    expect(await pending()).toHaveLength(2);
    sts.rules.push({ provider: 'google', exact: made.setup.subject });
    await verify(made.id);
    await tick(); // Deliver both facts before advancing past the outbox retention window.
    sts.rules.push({ provider: 'google', prefix: 'dba:' });
    await tick(7 * DAY);
    expect((await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'alice' })).body.status).toBe('refused');
    await tick();
    // The first two are now older than the verifier's window; inspect the most recent instead.
    expect((await decoded(deliveries.at(-1))).data.reason).toBe('rule_too_broad');
  });

  it('does not publish a failure during initial Azure propagation or accept a throttled negative probe', async () => {
    const azure = { provider: 'microsoft', name: 'Azure', target: { tenant_id: '11111111-2222-3333-4444-555555555555', client_id: 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee' } };
    const made = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: azure })).body;
    sts.propagating = 1;
    expect((await verify(made.id)).body).toMatchObject({ verified: false, last_error: { code: 'propagating' } });
    expect(await pending()).toHaveLength(0);
    const fresh = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: google })).body;
    sts.rules.push({ provider: 'google', exact: fresh.setup.subject });
    env.PROVIDER_FETCH = async (url, init) => {
      if (String(url) === 'https://sts.googleapis.com/v1/token') {
        const jwt = JSON.parse(init.body).subjectToken;
        if (JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url')).sub.startsWith('dba:probe:')) return Response.json({ error: 'rate_limit_exceeded' }, { status: 429 });
      }
      return sts.fetcher(url, init);
    };
    expect((await verify(fresh.id)).body).toMatchObject({ verified: false, status: 'verifying', last_error: { code: 'probe_inconclusive' } });
    expect(await pending()).toHaveLength(0);
  });

  it('sends one limit event at the paid cap edge, keeps later refusals free and records the full cost', async () => {
    const made = await link(google, price('link_token') + price('broker_fee'));
    expect((await token(made.id)).status).toBe(200);
    const before = await balance();
    const generated = await call(env, 'POST', '/api/v1/gemini/generate', { auth: 'alice', body: { model: 'gemini-2.5-flash', contents: [], generationConfig: { maxOutputTokens: 10 } } });
    expect(generated.status).toBe(200);
    expect(Number(generated.headers.get('DBA-Cost-Microdollars'))).toBe(price('broker_fee') + price('provider_event'));
    expect(await balance()).toBe(before - price('broker_fee') - price('provider_event'));
    const [queued] = await pending();
    expect(queued.data).toMatchObject({ link: made.id, reason: 'dba_fee_cap', status: 'at_limit', cap_microdollars: price('link_token') + price('broker_fee'), spent_microdollars: price('link_token') + price('broker_fee'), month: '2026-01' });
    const capped = await balance();
    expect((await token(made.id)).body.code).toBe('link_cap_reached');
    expect((await token(made.id)).body.code).toBe('link_cap_reached');
    expect(await balance()).toBe(capped);
    expect(await pending()).toHaveLength(1);
    await tick();
    expect((await decoded(deliveries[0])).type).toBe('google.link_limited');
    // A UTC month is a fresh cap episode. Notification fees never enter the link's spend row.
    t = Date.UTC(2026, 1, 1, 12);
    await token(made.id); await token(made.id);
    expect(await pending()).toHaveLength(1);
    const visible = (await call(env, 'GET', `/api/v1/links/${made.id}`, { auth: 'alice' })).body;
    expect(visible.spend_month).toMatchObject({ month: '2026-02', calls: 2, microdollars: 40 });
  });

  it('notifies on lowering a live cap or verifying an initially capped link, never on repeated checks', async () => {
    const made = await link();
    await token(made.id);
    const edit = await cap(made.id, 1);
    expect(edit.body).toMatchObject({ status: 'at_limit', event_cost_microdollars: price('provider_event'), cost_microdollars: price('trust_change') + price('provider_event') });
    await cap(made.id, 1); await verify(made.id);
    expect(await pending()).toHaveLength(1);
    await cap(made.id, null); await cap(made.id, 1);
    expect(await pending()).toHaveLength(2);
    await link(google, 1);
    expect(await pending()).toHaveLength(3);
  });

  it('does not charge or queue unselected types, and skips notifications without spare funds', async () => {
    await consent(['openai.link_failed']);
    const made = await link(google, price('link_token'));
    expect((await token(made.id)).body.cost_microdollars).toBe(price('link_token'));
    sts.rules.length = 0;
    const before = await balance(); await verify(made.id);
    expect(await pending()).toHaveLength(0);
    expect(await balance()).toBe(before);
    await consent();
    const fresh = await link(google, price('link_token'));
    await setFunds(env, 'alice', price('link_token'));
    expect((await token(fresh.id)).body).toMatchObject({ cost_microdollars: price('link_token'), balance_microdollars: 0 });
    expect(await pending()).toHaveLength(0);
    // A failing verify may still save the health state when its event cannot be funded.
    sts.rules.length = 0;
    await verify(fresh.id);
    expect((await call(env, 'GET', `/api/v1/links/${fresh.id}`, { auth: 'alice' })).body.status).toBe('needs_attention');
    expect(await pending()).toHaveLength(0);
    expect(await balance()).toBe(0);
  });

  it.each([429, 503])('retries HTTP %i once with stable id and fresh signatures, never another fee', async status => {
    const made = await link(google, price('link_token'));
    await token(made.id);
    const before = await balance(); answer = status;
    await tick();
    expect(await pending()).toHaveLength(1);
    const first = await decoded(deliveries[0]);
    answer = 204; await tick(60_000);
    const second = await decoded(deliveries[1]);
    expect(second.jti).toBe(first.jti);
    expect(second.iat).toBe(first.iat + 60);
    expect(deliveries[0].headers['Idempotency-Key']).toBe(deliveries[1].headers['Idempotency-Key']);
    expect(await balance()).toBe(before);
    expect(await pending()).toHaveLength(0);
  });

  it('drops a second failure, terminal 4xx and expired work with no unbounded retry', async () => {
    const made = await link(google, price('link_token'));
    await token(made.id); answer = 503;
    await tick(); await tick(60_000); await tick(60_000);
    expect(deliveries).toHaveLength(2); expect(await pending()).toHaveLength(0);
    await cap(made.id, null); await cap(made.id, 1); answer = 402;
    await tick(); expect(await pending()).toHaveLength(0);
    await cap(made.id, null); await cap(made.id, 1);
    await tick(LINK_EVENT_MAX_AGE_MS);
    expect(deliveries).toHaveLength(3); expect(await pending()).toHaveLength(0);
  });

  it.each(['replace', 'stop', 'revoke', 'flag'])('withdraws queued work on %s before sending it', async mode => {
    const made = await link(google, price('link_token'));
    await token(made.id);
    const before = await balance();
    if (mode === 'replace') await consent(allTypes, '@me/another_topic');
    if (mode === 'stop') await call(env, 'DELETE', '/api/v1/joined/events', { auth: 'alice' });
    if (mode === 'revoke') await call(env, 'DELETE', `/api/v1/credentials/${(await storage().get('events')).cid}`, { auth: 'alice' });
    if (mode === 'flag') env.PROVIDER_FLAGS = '{"d37_prices":false}';
    await tick();
    expect(deliveries).toHaveLength(0);
    expect(await pending()).toHaveLength(0);
    // The queued event's fee was for bounded delivery attempts and is never charged twice.
    if (mode === 'flag') expect(await balance()).toBe(before);
  });

  it('cannot mint against a replacement consent between the first check and token signing', async () => {
    const made = await link(google, price('link_token'));
    await token(made.id);
    const object = env.ACCOUNTS.get('alice');
    const mint = object.op_joined_events_token.bind(object);
    object.op_joined_events_token = async args => { await consent(allTypes, '@me/new_topic'); return mint(args, t); };
    await tick();
    expect(deliveries).toHaveLength(0);
    expect(await pending()).toHaveLength(0);
  });

  it('queues one cap event when concurrent paid handouts reach the final allowance', async () => {
    const made = await link(google, price('link_token'));
    const before = await balance();
    const results = await Promise.all([token(made.id), token(made.id)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 402]);
    expect(await pending()).toHaveLength(1);
    expect(await balance()).toBe(before - price('link_token') - price('provider_event'));
  });

  it('bounds the outbox and scans past sleeping retries without spinning alarms', async () => {
    const made = await link();
    const object = env.ACCOUNTS.get('alice');
    for (let i = 0; i < LINK_EVENT_MAX_PENDING; i++) {
      await object.tx(tx => object.queueLinkEvent(tx, made, 'link_limited', { status: 'at_limit', reason: 'dba_fee_cap' }, t));
    }
    const before = await balance();
    expect(await object.tx(tx => object.queueLinkEvent(tx, made, 'link_limited', {}, t))).toBeNull();
    expect(await balance()).toBe(before);
    answer = 503; t += 1000;
    expect(await object.deliverLinkEvents(t)).toBe(t + 1000);
    expect(deliveries).toHaveLength(10);
    expect(await object.deliverLinkEvents(t)).toBe(t + 1000);
    expect(deliveries).toHaveLength(20);
    await object.deliverLinkEvents(t); await object.deliverLinkEvents(t);
    expect(await object.deliverLinkEvents(t)).toBe(t + 60_000);
    expect(deliveries).toHaveLength(50);
  });

  it('preserves the alarm for an event queued while an earlier delivery awaits the network', async () => {
    const first = await link(google, price('link_token'));
    const second = await link(google, price('link_token'));
    await token(first.id);
    const entered = Promise.withResolvers(); const release = Promise.withResolvers();
    const fetcher = env.JOINED_FETCH; let waiting = true;
    env.JOINED_FETCH = async (url, init) => {
      if (init?.method === 'POST' && waiting) { waiting = false; entered.resolve(); await release.promise; }
      return fetcher(url, init);
    };
    t += 1000;
    const alarm = runAlarms(env); await entered.promise;
    await token(second.id);
    release.resolve(); await alarm;
    expect((await pending()).map(row => row.data.link)).toEqual([second.id]);
    expect(storage().alarm).toBe(t + 1000);
    await tick();
    expect(deliveries).toHaveLength(2);
    expect(await pending()).toHaveLength(0);
  });
});

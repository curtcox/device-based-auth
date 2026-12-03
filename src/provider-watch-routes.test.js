import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, meter, ORIGIN } from '../test-utils/env.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { verifySiteEvent, verifyStandardWebhook, newWebhookSecret } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// VX4(a) watch routes (STATUS B17 VX4, B15 MS4, B16 GO4): Graph change notifications and Google
// push channels, each route owning one vendor subscription that DBA renews.

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const DAY = 86_400_000;
let env; let graph; let google; let t; const realNow = Date.now;
const deliveries = [];

const pathOf = url => { const u = new URL(url); return `${u.pathname}${u.search}`; };
const balance = async (who = 'alice') => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  deliveries.length = 0;
  graph = createFakeGraph({
    now: () => t,
    validate: async (url, token) => (await call(env, 'POST', `${pathOf(url)}?validationToken=${encodeURIComponent(token)}`)).body
  });
  google = createFakeGoogle({ now: () => t });
  for (const code of ['ms_alice', 'ms_bob']) graph.addCode(code);
  google.addCode('go_alice');
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true, google_operator_client: true }),
    MS_OPERATOR_CLIENT_ID: graph.clientId,
    MS_OPERATOR_CLIENT_SECRET: graph.clientSecret,
    GOOGLE_OPERATOR_CLIENT_ID: google.clientId,
    GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => {
      if (String(url).startsWith('https://hooks.example/')) {
        deliveries.push({ url: String(url), headers: Object.fromEntries(new Headers(init.headers).entries()), body: init.body });
        return new Response('ok');
      }
      return (await graph.fetcher(url, init)) ?? (await google.fetcher(url, init));
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  expect((await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_alice' } })).status).toBe(200);
  expect((await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_alice' } })).status).toBe(200);
});
afterEach(() => { Date.now = realNow; });

const notify = (route, body) => call(env, 'POST', pathOf(route), { body });

describe('VX4(a) Microsoft Graph change-notification routes (B15 MS4)', () => {
  it('opens a validated subscription, delivers only authentic matching notifications, dedupes, renews at two-thirds and charges provider_watch once a period', async () => {
    const dry = await call(env, 'POST', '/api/v1/microsoft/routes?dry_run=1', { auth: 'alice', body: {} });
    expect(dry.body).toMatchObject({ op: 'trust_change', price_microdollars: price('trust_change') });
    const bad = await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['created'], source: { resource: 'me/drive/secret' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } } });
    expect(bad.body.code).toBe('invalid_route');
    const badEvent = await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['push'], source: { resource: 'me/messages' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } } });
    expect(badEvent.body.code).toBe('invalid_route');
    const agent = await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', headers: { 'Signature-Agent': '"https://chatgpt.com"' }, body: {} });
    expect(agent.body.code).toBe('agent_not_allowed');

    const before = await balance();
    const secret = newWebhookSecret();
    const created = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'alice',
      body: { events: ['created'], source: { resource: 'me/messages' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms', secret } }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.watch).toMatchObject({ id: 'sub-1', status: 'live' });
    expect(JSON.stringify(created.body)).not.toMatch(/secret_digest|clientState/);
    expect(await balance()).toBe(before - price('trust_change'));
    const sub = graph.subscriptions.get('sub-1');
    expect(sub).toMatchObject({ resource: 'me/messages', changeType: 'created' });
    expect(sub.notificationUrl).toMatch(new RegExp(`^${ORIGIN}/api/v1/microsoft/notifications/`));
    expect(sub.clientState.length).toBeLessThanOrEqual(128);

    // A forged clientState is refused and queues nothing; the real one is accepted.
    expect((await notify(sub.notificationUrl, graph.notification('sub-1', { clientState: 'forged' }))).status).toBe(403);
    const ok = graph.notification('sub-1', { resourceId: 'msg-42' });
    expect((await notify(sub.notificationUrl, ok)).status).toBe(202);
    expect((await notify(sub.notificationUrl, ok)).status).toBe(202); // Graph's retry: deduped
    expect((await notify(sub.notificationUrl, graph.notification('sub-1', { changeType: 'updated' }))).status).toBe(202); // not routed
    t += 1000;
    await runAlarms(env);
    expect(deliveries).toHaveLength(1);
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const ev = await verifySiteEvent(deliveries[0].body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) });
    expect(ev.payload.type).toBe('microsoft.event');
    expect(ev.payload.data).toMatchObject({ provider: 'microsoft', event: 'created', resource_id: 'msg-42', subscription_id: 'sub-1', route_id: created.body.id });
    expect((await verifyStandardWebhook(deliveries[0].headers, deliveries[0].body, secret, { now: Math.floor(t / 1000) })).ok).toBe(true);

    // Renewal at two-thirds of the seven-day lifetime extends the subscription and charges the period.
    const beforeRenew = await balance();
    t += 5 * DAY;
    await runAlarms(env);
    const patched = graph.requests.filter(r => r.method === 'PATCH' && r.url.endsWith('/subscriptions/sub-1'));
    expect(patched).toHaveLength(1);
    expect(Date.parse(graph.subscriptions.get('sub-1').expirationDateTime)).toBeGreaterThan(t + 6 * DAY);
    expect(await balance()).toBe(beforeRenew - price('provider_watch'));
    t += 5 * DAY;
    await runAlarms(env);
    expect(graph.requests.filter(r => r.method === 'PATCH')).toHaveLength(2);
    expect(await balance()).toBe(beforeRenew - price('provider_watch')); // same 30-day period

    // Deleting the route deletes the Graph subscription.
    expect((await call(env, 'DELETE', `/api/v1/microsoft/routes/${created.body.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect(graph.subscriptions.size).toBe(0);
  });

  it('keeps a subscription that delivers to an Event Grid partner topic: no echo, no cursor, nothing delivered by DBA, renewed and charged as any route', async () => {
    const destination = { kind: 'event_grid', azure_subscription_id: '6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b', resource_group: 'rg-events', partner_topic: 'alice-mail', location: 'westus2' };
    const bad = await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['*'], source: { resource: 'me/messages' }, destination: { ...destination, resource_group: 'rg/../x' } } });
    expect(bad.body.code).toBe('invalid_route');
    const onGoogle = await call(env, 'POST', '/api/v1/google/routes', { auth: 'alice', body: { events: ['*'], source: { calendar_id: 'primary' }, destination } });
    expect(onGoogle.body.code).toBe('invalid_route');
    const created = await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['*'], source: { resource: 'drives/b!abc/root' }, destination } });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.destination).toEqual(destination);
    const sub = graph.subscriptions.get(created.body.watch.id);
    const url = 'EventGrid:?azuresubscriptionid=6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b&resourcegroup=rg-events&partnertopic=alice-mail&location=westus2';
    expect(sub).toMatchObject({ notificationUrl: url, lifecycleNotificationUrl: url, changeType: 'created,updated,deleted' });
    // No delta cursor: DBA never lists changes for this route.
    expect(graph.requests.some(r => r.url.includes('/delta'))).toBe(false);
    // Should anything reach DBA's notification URL for it, nothing is queued.
    const ours = (await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['created'], source: { resource: 'me/messages' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } } })).body;
    const notifyUrl = graph.subscriptions.get(ours.watch.id).notificationUrl;
    expect((await notify(notifyUrl, graph.notification(sub.id, { clientState: sub.clientState, resourceId: 'x' }))).status).toBe(403);
    const before = await balance();
    t += 20 * DAY;
    await runAlarms(env);
    expect(graph.requests.some(r => r.method === 'PATCH' && r.url.endsWith(`/subscriptions/${sub.id}`))).toBe(true);
    expect(await balance()).toBeLessThanOrEqual(before - price('provider_watch'));
    expect(deliveries).toHaveLength(0);
    expect((await call(env, 'DELETE', `/api/v1/microsoft/routes/${created.body.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect(graph.subscriptions.has(sub.id)).toBe(false);
  });

  it('handles lifecycle notifications: recreates a removed subscription and delivers missed as an event on a route without a cursor', async () => {
    // Mailbox routes have no delta cursor, so `missed` goes to the consumer (drive routes catch up: provider-watch-sync.test.js).
    const created = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'alice', body: { events: ['*'], source: { resource: 'me/messages' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const first = graph.subscriptions.get('sub-1');
    const removed = graph.lifecycle('sub-1', 'subscriptionRemoved');
    const missed = graph.lifecycle('sub-1', 'missed');
    expect((await notify(first.lifecycleNotificationUrl, missed)).status).toBe(202);
    graph.subscriptions.delete('sub-1');
    expect((await notify(first.lifecycleNotificationUrl, removed)).status).toBe(202);
    t += 1000;
    await runAlarms(env);
    expect(graph.subscriptions.has('sub-2')).toBe(true);
    expect(graph.subscriptions.get('sub-2').clientState).not.toBe(first.clientState);
    expect(deliveries).toHaveLength(1);
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    expect((await verifySiteEvent(deliveries[0].body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data.event).toBe('lifecycle.missed');
    // The old subscription's secret no longer opens the route; the new one does.
    expect((await notify(first.notificationUrl, { value: [{ ...graph.notification('sub-2').value[0], subscriptionId: 'sub-1', clientState: first.clientState }] })).status).toBe(403);
    expect((await notify(first.notificationUrl, graph.notification('sub-2', { changeType: 'updated' }))).status).toBe(202);
    const listed = await call(env, 'GET', '/api/v1/microsoft/routes', { auth: 'alice' });
    expect(listed.body.items[0].watch).toMatchObject({ id: 'sub-2', status: 'live' });
  });

  it('stops a route whose renewal the balance cannot pay, and fits provider_watch per renewal', async () => {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 150 } });
    expect((await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'bob', body: { code: 'ms_bob' } })).status).toBe(200);
    const created = await call(env, 'POST', '/api/v1/microsoft/routes', {
      auth: 'bob', body: { events: ['created'], source: { resource: 'me/events' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    t += 5 * DAY;
    await runAlarms(env);
    const listed = await call(env, 'GET', '/api/v1/microsoft/routes', { auth: 'bob' });
    expect(listed.body.items[0].watch).toMatchObject({ status: 'stopped', stopped_reason: 'insufficient_balance' });
    expect(graph.requests.filter(r => r.method === 'PATCH')).toHaveLength(0);

    // One renewal with its period charge, measured: well within a month's 91 DO requests and 183 rows.
    await call(env, 'POST', '/api/v1/microsoft/routes', { auth: 'alice', body: { events: ['created'], source: { resource: 'me/messages' }, destination: { kind: 'webhook', url: 'https://hooks.example/ms' } } });
    const m = meter(env);
    t += 5 * DAY; m.reset();
    await runAlarms(env);
    const got = m.read();
    // The period charge (1 DO request, 3 rows) plus one renewal (the alarm, 2 rows: route and rotated token).
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(1 + 1);
    expect(got.rowWrites).toBeLessThanOrEqual(3 + 2);
    const perRenewal = { doRequests: 1, rowWrites: 2 };
    expect(OPERATIONS.provider_watch.doRequests).toBeGreaterThanOrEqual(1 + 90 * perRenewal.doRequests);
    expect(OPERATIONS.provider_watch.rowWrites).toBeGreaterThanOrEqual(3 + 90 * perRenewal.rowWrites);
  });
});

describe('VX4(a) Google Calendar and Drive channel routes (B16 GO4)', () => {
  it('opens a channel, ignores sync, refuses a wrong token, delivers, rotates the channel on renewal and stops it on delete', async () => {
    const created = await call(env, 'POST', '/api/v1/google/routes', {
      auth: 'alice', body: { events: ['exists'], source: { resource: 'calendar:primary' }, destination: { kind: 'webhook', url: 'https://hooks.example/g' } }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const channelId = created.body.watch.id;
    expect(channelId.startsWith(`${created.body.id}-`)).toBe(true);
    const ch = google.channels.get(channelId);
    expect(ch.address).toMatch(new RegExp(`^${ORIGIN}/api/v1/google/channels/`));
    const channelPath = pathOf(ch.address);

    expect((await call(env, 'POST', channelPath, { headers: google.channelHeaders(channelId, { state: 'sync', number: 1 }) })).status).toBe(200);
    expect((await call(env, 'POST', channelPath, { headers: google.channelHeaders(channelId, { token: 'forged' }) })).status).toBe(403);
    expect((await call(env, 'POST', channelPath, { headers: google.channelHeaders(channelId, { number: 2 }) })).status).toBe(202);
    expect((await call(env, 'POST', channelPath, { headers: google.channelHeaders(channelId, { number: 2 }) })).status).toBe(202); // deduped
    t += 1000;
    await runAlarms(env);
    expect(deliveries).toHaveLength(1);
    const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
    const ev = await verifySiteEvent(deliveries[0].body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) });
    expect(ev.payload.type).toBe('google.event');
    expect(ev.payload.data).toMatchObject({ provider: 'google', event: 'exists', channel_id: channelId, message_number: '2' });

    // Renewal opens a new channel (new id and token) and stops the old one.
    t += 5 * DAY;
    await runAlarms(env);
    expect(google.channels.has(channelId)).toBe(false);
    expect(google.channels.size).toBe(1);
    const [nextId] = [...google.channels.keys()];
    expect((await call(env, 'POST', channelPath, { headers: { ...google.channelHeaders(nextId, { number: 3 }), 'X-Goog-Channel-ID': channelId } })).status).toBe(403);
    expect((await call(env, 'POST', channelPath, { headers: google.channelHeaders(nextId, { number: 3 }) })).status).toBe(202);

    expect((await call(env, 'DELETE', `/api/v1/google/routes/${created.body.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect(google.channels.size).toBe(0);
  });

  it('renews Drive file channels before their one-day expiry and refuses unknown sources', async () => {
    const bad = await call(env, 'POST', '/api/v1/google/routes', { auth: 'alice', body: { events: ['update'], source: { resource: 'gmail:me' }, destination: { kind: 'webhook', url: 'https://hooks.example/g' } } });
    expect(bad.body.code).toBe('invalid_route');
    const created = await call(env, 'POST', '/api/v1/google/routes', {
      auth: 'alice', body: { events: ['update', 'trash'], source: { resource: 'file:abc123' }, destination: { kind: 'webhook', url: 'https://hooks.example/g' } }
    });
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(created.body.watch.renew_at - t).toBeLessThanOrEqual(16 * 3600_000 + 1000);
    t += 17 * 3600_000;
    await runAlarms(env);
    const listed = await call(env, 'GET', '/api/v1/google/routes', { auth: 'alice' });
    expect(listed.body.items[0].watch.id).not.toBe(created.body.watch.id);
    expect(listed.body.items[0].watch.expires_at).toBeGreaterThan(t + 20 * 3600_000);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, meter, ORIGIN } from '../test-utils/env.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { verifySiteEvent } from '../packages/verify/src/index.js';
import { price } from './utils/pricing.js';
import { OPERATIONS } from './utils/cost-policy.js';

// VX4(a) watch routes, the alarm's part (STATUS B17 VX4, B15 MS4, B16 GO4; watch-sync.js): the
// changed item fetched with the owner's token, and catch-up from a Graph delta link or a Calendar
// sync token after notifications, `missed`, a recreated subscription or an expired cursor.

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const GRAPH = 'https://graph.microsoft.com/v1.0';
let env; let graph; let google; let t; const realNow = Date.now;
const deliveries = [];

const pathOf = url => { const u = new URL(url); return `${u.pathname}${u.search}`; };
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const notify = (url, body, headers) => call(env, 'POST', pathOf(url), { body, headers });
async function events() {
  const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
  return Promise.all(deliveries.map(async d => (await verifySiteEvent(d.body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data));
}
const route = (provider, resource, events = ['*']) => call(env, 'POST', `/api/v1/${provider}/routes`, {
  auth: 'alice', body: { events, source: { resource }, destination: { kind: 'webhook', url: `https://hooks.example/${provider}` } }
});
const settle = async () => { t += 1000; await runAlarms(env); };

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  deliveries.length = 0;
  graph = createFakeGraph({ now: () => t, validate: async (url, token) => (await call(env, 'POST', `${pathOf(url)}?validationToken=${encodeURIComponent(token)}`)).body });
  google = createFakeGoogle({ now: () => t });
  graph.addCode('ms_alice');
  google.addCode('go_alice');
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true, google_operator_client: true }),
    MS_OPERATOR_CLIENT_ID: graph.clientId, MS_OPERATOR_CLIENT_SECRET: graph.clientSecret,
    GOOGLE_OPERATOR_CLIENT_ID: google.clientId, GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => {
      if (String(url).startsWith('https://hooks.example/')) { deliveries.push({ body: init.body }); return new Response('ok'); }
      return (await graph.fetcher(url, init)) ?? (await google.fetcher(url, init));
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  expect((await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_alice' } })).status).toBe(200);
  expect((await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_alice' } })).status).toBe(200);
});
afterEach(() => { Date.now = realNow; });

describe('watch routes: the changed item (fetch)', () => {
  it('reads the mail a Graph notification names, trimmed, and goes thin when the read fails', async () => {
    graph.on('GET', /^\/v1\.0\/me\/messages\/msg-42\?\$select=/, () => ({ id: 'msg-42', subject: 'Invoice <b>', from: { emailAddress: { address: 'bob@example.com' } }, receivedDateTime: '2026-01-15T11:59:00Z', importance: 'high', hasAttachments: true, webLink: 'https://outlook.office.com/x', body: { content: 'never copied' } }));
    graph.on('GET', /^\/v1\.0\/me\/messages\/msg-gone/, () => new Response(JSON.stringify({ error: { message: 'gone' } }), { status: 404 }));
    const created = await route('microsoft', 'me/messages', ['created']);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const sub = graph.subscriptions.get('sub-1');
    const before = await balance();
    await notify(sub.notificationUrl, graph.notification('sub-1', { resourceId: 'msg-42' }));
    await notify(sub.notificationUrl, graph.notification('sub-1', { resourceId: 'msg-gone' }));
    await settle();
    const [first, second] = (await events()).sort((a, b) => a.resource_id.localeCompare(b.resource_id));
    expect(first).toMatchObject({ event: 'created', resource_id: 'msg-42', item: { id: 'msg-42', subject: 'Invoice <b>', from: 'bob@example.com', importance: 'high', has_attachments: true } });
    expect(JSON.stringify(first)).not.toContain('never copied');
    expect(second).toMatchObject({ resource_id: 'msg-gone', item_unavailable: 'microsoft_watch_gone' });
    expect(second.item).toBeUndefined();
    expect(before - await balance()).toBe(2 * price('provider_watch_event'));

    // One more, measured from receipt to delivery, fits provider_watch_event.
    deliveries.length = 0;
    const m = meter(env);
    m.reset();
    // The same item again with another resource path, so it is not a retry of the first.
    const again = graph.notification('sub-1', { resourceId: 'msg-42' });
    again.value[0].resource = 'me/messages/msg-42-again';
    await notify(sub.notificationUrl, again);
    await settle();
    const got = m.read();
    expect(deliveries).toHaveLength(1);
    expect(got.doRequests, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.provider_watch_event.doRequests);
    expect(got.rowWrites, got.ops.join(' ')).toBeLessThanOrEqual(OPERATIONS.provider_watch_event.rowWrites);
  });

  it('reads a Drive file\'s metadata for its channel calls, and never for removals', async () => {
    google.on('GET', /^\/drive\/v3\/files\/f1\?fields=/, () => ({ id: 'f1', name: 'Budget', mimeType: 'application/vnd.google-apps.spreadsheet', modifiedTime: '2026-01-15T11:00:00Z', webViewLink: 'https://docs.google.com/x', trashed: false }));
    const created = await route('google', 'file:f1');
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const ch = google.channels.get(created.body.watch.id);
    await call(env, 'POST', pathOf(ch.address), { headers: google.channelHeaders(ch.id, { state: 'update', number: 2 }) });
    await call(env, 'POST', pathOf(ch.address), { headers: google.channelHeaders(ch.id, { state: 'remove', number: 3 }) });
    await settle();
    const [removed, update] = (await events()).sort((a, b) => a.event.localeCompare(b.event));
    expect(update).toMatchObject({ event: 'update', item: { id: 'f1', name: 'Budget', web_link: 'https://docs.google.com/x', trashed: false } });
    expect(removed).toMatchObject({ event: 'remove' });
    expect(removed.item).toBeUndefined();
    expect(google.requests.filter(r => r.url.includes('/drive/v3/files/f1?'))).toHaveLength(1);
  });
});

describe('watch routes: catch-up from a cursor (sync)', () => {
  it('lists a drive\'s changes from its delta link once per burst of notifications, and again after missed and a recreated subscription', async () => {
    let page = 0;
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/root\/delta\?token=latest$/, () => ({ value: [], '@odata.deltaLink': `${GRAPH}/drives/drv1/root/delta?token=d0` }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/root\/delta\?token=d0$/, () => ({
      value: [
        { id: 'root', root: {}, name: 'root' },
        { id: 'a', name: 'plan.docx', createdDateTime: '2026-01-15T11:00:00Z', lastModifiedDateTime: '2026-01-15T11:00:00Z', cTag: 'c1', size: 10, webUrl: 'https://x/a' }
      ],
      '@odata.nextLink': `${GRAPH}/drives/drv1/root/delta?token=p1`
    }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/root\/delta\?token=p1$/, () => ({ value: [{ id: 'b', deleted: { state: 'deleted' } }], '@odata.deltaLink': `${GRAPH}/drives/drv1/root/delta?token=d1` }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/root\/delta\?token=d1$/, () => ({ value: [{ id: 'a', name: 'plan.docx', createdDateTime: '2026-01-15T11:00:00Z', lastModifiedDateTime: '2026-01-15T12:30:00Z', cTag: `c${2 + page++}` }], '@odata.deltaLink': `${GRAPH}/drives/drv1/root/delta?token=d1` }));
    const created = await route('microsoft', 'drives/drv1/root', ['created', 'updated', 'deleted']);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(JSON.stringify(created.body)).not.toContain('token=d0');
    const sub = graph.subscriptions.get('sub-1');
    for (let i = 0; i < 3; i++) await notify(sub.notificationUrl, graph.notification('sub-1', { changeType: 'updated', resourceId: `x${i}` }));
    await settle();
    expect(graph.requests.filter(r => r.url.includes('token=d0'))).toHaveLength(1);
    expect((await events()).map(e => [e.event, e.item.id]).sort()).toEqual([['created', 'a'], ['deleted', 'b']]);
    expect(await events()).toEqual(expect.arrayContaining([expect.objectContaining({ resource: 'drives/drv1/root', item: expect.objectContaining({ name: 'plan.docx', size: 10, web_url: 'https://x/a' }) })]));

    // `missed` catches up instead of being delivered; a recreated subscription catches up too.
    deliveries.length = 0;
    await notify(sub.lifecycleNotificationUrl, graph.lifecycle('sub-1', 'missed'));
    await settle();
    const removed = graph.lifecycle('sub-1', 'subscriptionRemoved');
    graph.subscriptions.delete('sub-1');
    await notify(sub.lifecycleNotificationUrl, removed);
    await settle();
    await settle();
    expect(graph.subscriptions.has('sub-2')).toBe(true);
    expect((await events()).map(e => [e.event, e.item.id])).toEqual([['updated', 'a'], ['updated', 'a']]);
    expect(graph.requests.filter(r => r.url.includes('token=d1'))).toHaveLength(2);
  });

  it('restarts from now with one resync event when Graph says the delta link expired', async () => {
    let expired = false;
    graph.on('GET', /\/lists\/l1\/items\/delta\?token=latest$/, () => ({ value: [], '@odata.deltaLink': `${GRAPH}/sites/s1/lists/l1/items/delta?token=${expired ? 'fresh' : 'old'}` }));
    graph.on('GET', /\/lists\/l1\/items\/delta\?token=old$/, () => { expired = true; return new Response(JSON.stringify({ error: { code: 'resyncRequired' } }), { status: 410 }); });
    graph.on('GET', /\/lists\/l1\/items\/delta\?token=fresh$/, () => ({ value: [{ id: '7', lastModifiedDateTime: '2026-01-15T12:00:00Z', eTag: 'e7', webUrl: 'https://x/7' }], '@odata.deltaLink': `${GRAPH}/sites/s1/lists/l1/items/delta?token=fresh` }));
    const created = await route('microsoft', 'sites/s1/lists/l1');
    const sub = graph.subscriptions.get('sub-1');
    await notify(sub.notificationUrl, graph.notification('sub-1', { changeType: 'updated' }));
    await settle();
    await notify(sub.notificationUrl, graph.notification('sub-1', { changeType: 'updated', resourceId: 'again' }));
    await settle();
    expect((await events()).map(e => e.event)).toEqual(['resync', 'updated']);
    expect((await events())[1]).toMatchObject({ item: { id: '7' }, route_id: created.body.id });
  });

  it('lists a calendar\'s changes from its sync token, and a calendar too large to list stays thin', async () => {
    google.on('GET', /^\/calendar\/v3\/calendars\/work%40example\.com\/events\?showDeleted=true&maxResults=2500&fields=/, () => ({ nextSyncToken: 's1' }));
    google.on('GET', /^\/calendar\/v3\/calendars\/work%40example\.com\/events\?.*syncToken=s1/, () => ({
      items: [
        { id: 'e1', status: 'confirmed', summary: 'Standup', start: { dateTime: '2026-01-16T09:00:00Z' }, end: { dateTime: '2026-01-16T09:15:00Z' }, organizer: { email: 'boss@example.com' }, updated: '2026-01-15T12:00:00Z', htmlLink: 'https://calendar.google.com/e1', description: 'never copied' },
        { id: 'e2', status: 'cancelled', updated: '2026-01-15T12:00:01Z' }
      ],
      nextSyncToken: 's2'
    }));
    google.on('GET', /^\/calendar\/v3\/calendars\/work%40example\.com\/events\?.*syncToken=s2/, () => ({ items: [], nextSyncToken: 's2' }));
    const created = await route('google', 'calendar:work@example.com', ['exists']);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    const ch = google.channels.get(created.body.watch.id);
    await call(env, 'POST', pathOf(ch.address), { headers: google.channelHeaders(ch.id, { number: 2 }) });
    await settle();
    const got = await events();
    expect(got).toHaveLength(1); // the cancelled event is `not_exists`, which this route does not take
    expect(got[0]).toMatchObject({ event: 'exists', item: { id: 'e1', summary: 'Standup', start: '2026-01-16T09:00:00Z', organizer: 'boss@example.com', web_link: 'https://calendar.google.com/e1' } });
    expect(JSON.stringify(got[0])).not.toContain('never copied');
    await call(env, 'POST', pathOf(ch.address), { headers: google.channelHeaders(ch.id, { number: 3 }) });
    await settle();
    expect(google.requests.filter(r => r.url.includes('syncToken=s2'))).toHaveLength(1);
    expect(deliveries).toHaveLength(1);

    // A calendar whose first listing never ends within four pages gets no cursor: thin channel calls.
    google.on('GET', /^\/calendar\/v3\/calendars\/huge\/events\?showDeleted=true&maxResults=2500/, () => ({ nextPageToken: 'more' }));
    const huge = await route('google', 'calendar:huge');
    expect(huge.status, JSON.stringify(huge.body)).toBe(200);
    expect(huge.body.watch.sync_unavailable).toBe(true);
    const hc = google.channels.get(huge.body.watch.id);
    deliveries.length = 0;
    await call(env, 'POST', pathOf(hc.address), { headers: google.channelHeaders(hc.id, { number: 2 }) });
    await settle();
    expect(await events()).toEqual([expect.objectContaining({ event: 'exists', channel_id: hc.id })]);
  });
});

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { createFakeGmail } from '../test-utils/fakes/gmail.js';
import { verifySiteEvent } from '../packages/verify/src/index.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { price } from './utils/pricing.js';

// STATUS B16 GO4 GO2, B17 VX4 (watch-google-gmail.js): Gmail mailbox routes on a workspace link.
// Gmail publishes to the link's own topic, its push subscription calls /api/v1/google/push/<link>
// with a token for the link's service account, and the alarm lists INBOX messages added since the
// route's history id with a delegated token for that mailbox.

const SA = 'dba-mail@my-project.iam.gserviceaccount.com';
const GMAIL = 'https://www.googleapis.com/auth/gmail.metadata';
const BOB = 'bob@example.com';
const HOUR = 3600_000;
const workspace = {
  provider: 'google', name: 'Mail watching', kinds: ['workspace'],
  target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'my-project', service_account: SA, domains: ['example.com'], delegated_scopes: [GMAIL], gmail_topic: 'dba-gmail' }
};
let env; let sts; let gmail; let issuer; let t; const realNow = Date.now;
const deliveries = [];

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const settle = async () => { t += 1000; await runAlarms(env); };
async function events() {
  const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
  return Promise.all(deliveries.map(async d => (await verifySiteEvent(d.body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data));
}
const pushPath = link => `/api/v1/google/push/${link}`;
const pushToken = (link, claims = {}) => issuer.token({ aud: `${ORIGIN}${pushPath(link)}`, email: SA, email_verified: true, sub: '99887766', ...claims }, { now: Math.floor(t / 1000) });
const push = async (link, body, claims) => call(env, 'POST', pushPath(link), { body, headers: { Authorization: `Bearer ${await pushToken(link, claims)}` } });
const route = (link, mailbox = BOB, extra = {}) => call(env, 'POST', '/api/v1/google/routes', {
  auth: 'alice', body: { events: ['gmail.message.added'], link_id: link, source: { resource: `mailbox:${mailbox}` }, destination: { kind: 'webhook', url: 'https://hooks.example/gmail' }, ...extra }
});

async function liveLink(body = workspace) {
  const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body })).body;
  sts.rules.push({ provider: 'google', exact: link.setup.subject });
  expect((await call(env, 'POST', `/api/v1/links/${link.id}/verify`, { auth: 'alice' })).body.status).toBe('live');
  return link;
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  deliveries.length = 0;
  clearIssuerKeys();
  env = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ google_operator_client: true, google_pubsub_sources: true }) });
  issuer = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.delegations.push({ client: SA, scopes: [GMAIL] });
  gmail = createFakeGmail({ now: () => t });
  const hooks = async (url, init) => String(url).startsWith('https://hooks.example/') ? (deliveries.push({ body: init.body }), new Response('ok')) : null;
  env.PROVIDER_FETCH = combineFetchers(hooks, issuer.fetcher, sts.fetcher, gmail.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 2_000_000 } });
});
afterEach(() => { Date.now = realNow; });

describe('Gmail mailbox routes on workspace links', () => {
  it('sets up the link topic and its push subscription to this link', async () => {
    const link = (await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: workspace })).body;
    expect(link.target.gmail_topic).toBe('dba-gmail');
    const snippet = link.setup.snippets.gcloud;
    expect(snippet).toContain('gcloud pubsub topics create dba-gmail --project=my-project');
    expect(snippet).toContain('--member=serviceAccount:gmail-api-push@system.gserviceaccount.com');
    expect(snippet).toContain(`--push-endpoint=${ORIGIN}/api/v1/google/push/${link.id} --push-auth-service-account=${SA}`);
    for (const target of [{ ...workspace.target, gmail_topic: 'goog-x' }, { ...workspace.target, project_id: undefined }, { ...workspace.target, delegated_scopes: ['https://www.googleapis.com/auth/admin.directory.group.readonly'] }]) {
      expect((await call(env, 'POST', '/api/v1/links', { auth: 'alice', body: { ...workspace, target } })).body.code).toBe('invalid_link');
    }
  });

  it('watches the mailbox through the link topic and delivers INBOX mail added after it', async () => {
    const link = await liveLink();
    gmail.addMessage(BOB, { id: 'before' });
    const before = await balance();
    const created = await route(link.id);
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(before - await balance()).toBe(price('trust_change'));
    expect(gmail.box(BOB).watch).toMatchObject({ topicName: 'projects/my-project/topics/dba-gmail', labelIds: ['INBOX'] });
    expect(sts.signed.at(-1).payload).toMatchObject({ sub: BOB, scope: GMAIL });
    const listed = (await call(env, 'GET', '/api/v1/google/routes', { auth: 'alice' })).body.items;
    expect(listed).toEqual([expect.objectContaining({ id: created.body.id, installation_id: link.id, watch: expect.objectContaining({ status: 'live', source: expect.objectContaining({ kind: 'mailbox', id: BOB }) }) })]);

    t += 60_000;
    gmail.addMessage(BOB, { id: 'm-1', subject: 'Quarterly numbers' });
    gmail.addMessage(BOB, { id: 'sent', labels: ['SENT'] });
    const paid = await balance();
    expect((await push(link.id, gmail.push(BOB, 'p-1'))).status).toBe(204);
    expect((await push(link.id, gmail.push(BOB, 'p-1'))).status).toBe(204); // Pub/Sub redelivers
    await settle();
    const [only, ...rest] = await events();
    expect(rest).toHaveLength(0);
    expect(only).toMatchObject({ provider: 'google', event: 'gmail.message.added', mailbox: BOB, installation_id: link.id, item: { id: 'm-1', thread_id: 't-m-1', subject: 'Quarterly numbers', from: 'Bob <bob@example.com>', label_ids: ['INBOX', 'UNREAD'] } });
    expect(only.item).not.toHaveProperty('to');
    expect(paid - await balance()).toBe(price('provider_watch_event'));
    expect(gmail.requests.some(r => r.path.endsWith('/messages/m-1') && r.search.includes('format=metadata'))).toBe(true);

    // A push for the other mailbox, or signed for anyone but the link's service account, is not this route's.
    deliveries.length = 0;
    gmail.addMessage(BOB, { id: 'm-2' });
    expect((await push(link.id, gmail.push('carol@example.com', 'p-2'))).status).toBe(204);
    expect((await push(link.id, gmail.push(BOB, 'p-3'), { email: 'dba-push@dba-ops.iam.gserviceaccount.com' })).status).toBe(401);
    expect((await push(link.id, gmail.push(BOB, 'p-4'), { aud: `${ORIGIN}/api/v1/google/push` })).status).toBe(401);
    expect((await call(env, 'POST', pushPath('lnk_NOSUCHLINK00'), { body: gmail.push(BOB, 'p-5') })).status).toBe(404);
    await settle();
    expect(deliveries).toHaveLength(0);
  });

  it('renews daily and catches up what a dropped push missed, and starts again when history is gone', async () => {
    const link = await liveLink();
    expect((await route(link.id)).status).toBe(200);
    const firstWatch = gmail.box(BOB).watch.at;
    gmail.addMessage(BOB, { id: 'dropped' });
    t += 24 * HOUR + 1000;
    await runAlarms(env);
    await settle();
    expect(gmail.box(BOB).watch.at).toBeGreaterThan(firstWatch);
    expect((await events()).map(e => e.item?.id)).toEqual(['dropped']);

    deliveries.length = 0;
    gmail.addMessage(BOB, { id: 'lost' });
    gmail.forgetHistory(BOB);
    expect((await push(link.id, gmail.push(BOB, 'p-9'))).status).toBe(204);
    await settle();
    expect(await events()).toEqual([expect.objectContaining({ event: 'resync', mailbox: BOB })]);
  });

  it('refuses mailboxes, links and grants it cannot use', async () => {
    const link = await liveLink();
    expect((await route(undefined)).body.code).toBe('invalid_route');
    expect((await route(link.id, 'mallory@other.example')).body.code).toBe('mailbox_not_in_link');
    const noTopic = await liveLink({ ...workspace, target: { ...workspace.target, gmail_topic: undefined } });
    expect((await route(noTopic.id)).body.code).toBe('link_topic_missing');
    sts.delegations.length = 0;
    expect((await route(link.id, 'carol@example.com')).body).toMatchObject({ code: 'delegation_refused' });
    expect(gmail.box('carol@example.com').watch).toBeNull();
  });

  it('stops the Gmail watch with its last route, and a deleted link stops its routes', async () => {
    const link = await liveLink();
    const a = (await route(link.id)).body;
    const b = (await route(link.id)).body;
    expect((await call(env, 'DELETE', `/api/v1/google/routes/${a.id}`, { auth: 'alice' })).body).toMatchObject({ deleted: true });
    expect(gmail.box(BOB).stops).toBe(0);
    expect((await call(env, 'DELETE', `/api/v1/google/routes/${b.id}`, { auth: 'alice' })).body).toMatchObject({ deleted: true });
    expect(gmail.box(BOB).stops).toBe(1);

    const c = (await route(link.id)).body;
    expect((await call(env, 'DELETE', `/api/v1/links/${link.id}`, { auth: 'alice' })).status).toBe(200);
    t += 24 * HOUR + 1000;
    await runAlarms(env);
    const { install } = await env.PROVIDERS_DO.get(env.PROVIDERS_DO.idFromName(`google:link:${link.id}`)).fetch(new Request('https://internal/', { method: 'POST', body: JSON.stringify({ op: 'get-install' }) })).then(r => r.json());
    expect(install.target.push_account).toBe(SA);
    const stored = await env.PROVIDERS_DO.get(env.PROVIDERS_DO.idFromName(`google:link:${link.id}`)).fetch(new Request('https://internal/', { method: 'POST', body: JSON.stringify({ op: 'route-list' }) })).then(r => r.json());
    expect(stored.items.find(r => r.id === c.id).watch).toMatchObject({ status: 'stopped', stopped_reason: 'not_found' });
  });
});

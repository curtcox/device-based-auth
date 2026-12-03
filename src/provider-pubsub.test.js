import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms, ORIGIN } from '../test-utils/env.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { fakeOidcIssuer } from '../test-utils/fakes/oidc-issuer.js';
import { verifySiteEvent } from '../packages/verify/src/index.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { price } from './utils/pricing.js';

// VX4(a) Pub/Sub sources (STATUS B16 GO4, B17 VX4; watch-google-forms.js, pubsub-push.js): a
// Forms response watch publishing to the operator topic, pushed back with a Google-signed token.

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const PUSH_ACCOUNT = 'dba-push@dba-ops.iam.gserviceaccount.com';
const PUSH = '/api/v1/google/push';
const FORM = 'form_1AbC';
let env; let google; let issuer; let t; const realNow = Date.now;
const deliveries = [];

const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
const settle = async () => { t += 1000; await runAlarms(env); };
async function events() {
  const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
  return Promise.all(deliveries.map(async d => (await verifySiteEvent(d.body, { jwks, issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) })).payload.data));
}
const pushToken = (claims = {}) => issuer.token({ aud: `${ORIGIN}${PUSH}`, email: PUSH_ACCOUNT, email_verified: true, sub: '1122334455', ...claims }, { now: Math.floor(t / 1000) });
const push = async (body, claims) => call(env, 'POST', PUSH, { body, headers: { Authorization: `Bearer ${await pushToken(claims)}` } });
const formRoute = () => call(env, 'POST', '/api/v1/google/routes', {
  auth: 'alice', body: { events: ['response'], source: { resource: `form:${FORM}` }, destination: { kind: 'webhook', url: 'https://hooks.example/forms' } }
});

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  deliveries.length = 0;
  clearIssuerKeys();
  google = createFakeGoogle({ now: () => t });
  google.addCode('go_alice');
  issuer = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ google_operator_client: true, google_pubsub_sources: true }),
    GOOGLE_OPERATOR_CLIENT_ID: google.clientId, GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret,
    GOOGLE_PUBSUB_TOPIC: 'projects/dba-ops/topics/dba-events', GOOGLE_PUBSUB_PUSH_ACCOUNT: PUSH_ACCOUNT,
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => {
      if (String(url).startsWith('https://hooks.example/')) { deliveries.push({ body: init.body }); return new Response('ok'); }
      return (await issuer.fetcher(url)) ?? (await google.fetcher(url, init)) ?? new Response('no network', { status: 599 });
    }
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  expect((await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_alice' } })).status).toBe(200);
});
afterEach(() => { Date.now = realNow; });

describe('Google Pub/Sub sources: Forms responses', () => {
  it('watches a form through the operator topic and delivers responses submitted after it', async () => {
    google.addFormResponse(FORM, { id: 'before', at: t - 1000 });
    const before = await balance();
    const created = await formRoute();
    expect(created.status, JSON.stringify(created.body)).toBe(200);
    expect(before - await balance()).toBe(price('trust_change'));
    const [watch] = [...google.formWatches.values()];
    expect(watch).toMatchObject({ formId: FORM, eventType: 'RESPONSES', target: { topic: { topicName: 'projects/dba-ops/topics/dba-events' } } });
    expect(watch.id).toMatch(/^g109876543210987654321-[a-z0-9]{12}$/);

    t += 60_000;
    google.addFormResponse(FORM, { id: 'r-1', email: 'bob@example.com', answers: ['q1', 'q2'] });
    const paid = await balance();
    expect((await push(google.formPush(watch.id, 'm-1'))).status).toBe(204);
    expect((await push(google.formPush(watch.id, 'm-1'))).status).toBe(204); // Pub/Sub redelivers
    await settle();
    const [only, ...rest] = await events();
    expect(rest).toHaveLength(0);
    expect(only).toMatchObject({ provider: 'google', event: 'response', form_id: FORM, item: { id: 'r-1', respondent: 'bob@example.com', answers: 2 } });
    expect(JSON.stringify(only)).not.toContain('secret answer');
    expect(paid - await balance()).toBe(price('provider_watch_event'));

    // A second push lists again from the cursor: r-1 is not delivered twice.
    t += 60_000;
    google.addFormResponse(FORM, { id: 'r-2' });
    deliveries.length = 0;
    expect((await push(google.formPush(watch.id, 'm-2'))).status).toBe(204);
    await settle();
    expect((await events()).map(e => e.item.id)).toEqual(['r-2']);
  });

  it('takes a push only with a Google-signed token for this URL from the operator push account', async () => {
    await formRoute();
    const [watch] = [...google.formWatches.values()];
    google.addFormResponse(FORM, { id: 'r-1', at: t + 1 });
    const body = google.formPush(watch.id);
    expect((await call(env, 'POST', PUSH, { body })).status).toBe(401);
    expect((await push(body, { aud: `${ORIGIN}/api/v1/google/channels/x` })).status).toBe(401);
    expect((await push(body, { email: 'someone@evil.example' })).status).toBe(401);
    expect((await push(body, { email_verified: false })).status).toBe(401);
    const other = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
    const forged = await other.token({ aud: `${ORIGIN}${PUSH}`, email: PUSH_ACCOUNT, email_verified: true }, { now: Math.floor(t / 1000) });
    expect((await call(env, 'POST', PUSH, { body, headers: { Authorization: `Bearer ${forged}` } })).status).toBe(401);
    // A channel call naming the Forms watch is refused: Pub/Sub watches take only verified pushes.
    const ref = btoa('109876543210987654321').replace(/=+$/, '');
    expect((await call(env, 'POST', `/api/v1/google/channels/${ref}`, { headers: { 'X-Goog-Channel-ID': watch.id, 'X-Goog-Channel-Token': watch.id, 'X-Goog-Resource-State': 'exists', 'X-Goog-Message-Number': '9' } })).status).toBe(403);
    // Pushes for watches nobody has are acknowledged, so Pub/Sub stops retrying them.
    expect((await push({ message: { attributes: { watchId: 'g1-aaaaaaaaaaaa', eventType: 'RESPONSES', formId: 'x' }, messageId: '7' } })).status).toBe(204);
    await settle();
    expect(deliveries).toHaveLength(0);
  });

  it('renews the watch before its seven days end and deletes it with the route', async () => {
    const created = await formRoute();
    const [watch] = [...google.formWatches.values()];
    const firstExpiry = watch.expireTime;
    t += 5 * 86_400_000;
    await runAlarms(env);
    expect(google.formWatches.get(watch.id).expireTime > firstExpiry).toBe(true);
    expect(google.formWatches.size).toBe(1);
    expect((await call(env, 'DELETE', `/api/v1/google/routes/${created.body.id}`, { auth: 'alice' })).body.deleted).toBe(true);
    expect(google.formWatches.size).toBe(0);
  });

  it('is off without its flag and its operator topic', async () => {
    env.PROVIDER_FLAGS = JSON.stringify({ google_operator_client: true });
    expect((await call(env, 'POST', PUSH, { body: {} })).status).toBe(503);
    env.PROVIDER_FLAGS = JSON.stringify({ google_operator_client: true, google_pubsub_sources: true });
    delete env.GOOGLE_PUBSUB_TOPIC;
    const before = await balance();
    expect(await formRoute()).toMatchObject({ status: 503, body: { code: 'provider_not_configured' } });
    expect(await balance()).toBe(before);
  });
});

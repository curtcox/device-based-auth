import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { generateKeyPair, exportPublicJwk } from '../packages/verify/src/jose.js';
import { signJwt } from '../packages/verify/src/jwt.js';
import { verifySiteEvent } from '../packages/verify/src/site-events.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { jwks } from './services/issuer.js';
import { testEnv, call, runAlarms, ORIGIN } from '../test-utils/env.js';
import { joinedSummary } from '../test-utils/joined.js';
import { price } from './utils/pricing.js';

// task B16 GO6 (todo/google_integration.md §10.1): Chat app mode inbound. The binding account's
// own plain messages to the app in its bound space become google.event site events (chat.message)
// on the topic and budget the owner chose for DBA's events; nobody else's are forwarded.

let env; let t; let deliveries; let headers; let tokens; const realNow = Date.now;
const AUD = () => `${env.APP_ORIGIN}/workspace-addon/event`;

async function googleSigner() {
  const pair = await generateKeyPair(false);
  const jwk = { ...(await exportPublicJwk(pair.publicKey)), kid: 'goog-in-1', alg: 'ES256', use: 'sig' };
  const fetcher = async url => {
    const s = String(url);
    if (s === 'https://accounts.google.com/.well-known/openid-configuration') return Response.json({ issuer: 'https://accounts.google.com', jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs' });
    if (s === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
    return new Response('not found', { status: 404 });
  };
  const sign = claims => { const now = Math.floor(Date.now() / 1000); return signJwt({ alg: 'ES256', kid: jwk.kid, typ: 'JWT' }, { iss: 'https://accounts.google.com', iat: now, exp: now + 300, ...claims }, pair.privateKey); };
  return { fetcher, sign };
}

beforeEach(async () => {
  clearIssuerKeys();
  t = Date.UTC(2026, 11, 15, 12); Date.now = () => t;
  deliveries = [];
  const google = await googleSigner();
  env = await testEnv({ GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT: 'addon@gserviceaccount.com', JOINED_FETCH: async (url, init) => {
    if (init?.method === 'POST') { deliveries.push({ url: String(url), ...init }); return new Response(null, { status: 204 }); }
    return Response.json(joinedSummary(new URL(url).hostname));
  } });
  env.PROVIDER_FETCH = google.fetcher;
  headers = { Authorization: `Bearer ${await google.sign({ aud: AUD(), email: 'addon@gserviceaccount.com', email_verified: true, sub: 'sys-1' })}` };
  tokens = {};
  for (const [who, sub] of [['alice', '100000000000000000001'], ['bob', '100000000000000000002']]) {
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
    expect((await call(env, 'POST', '/api/v1/dev/identities', { auth: who, body: { provider: 'google', instance: 'accounts.google.com', subject: sub, display: { email: `${who}@example.com` } } })).status).toBe(200);
    tokens[who] = await google.sign({ aud: AUD(), sub, email: `${who}@example.com` });
  }
  await call(env, 'POST', '/api/v1/joined', { auth: 'alice', body: { sites: ['subetha.us'] } });
  await call(env, 'GET', '/api/v1/joined', { auth: 'alice' });
  expect((await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/chat', sources: { 'devicebasedauth.org': ['google.event'] }, budget_microdollars_per_month: 100_000 } })).status).toBe(200);
});
afterEach(() => { Date.now = realNow; });

const event = (who, chat) => call(env, 'POST', '/workspace-addon/event', { headers, body: { authorizationEventObject: { userIdToken: tokens[who] }, chat } });
const space = { name: 'spaces/SPACE1', displayName: 'Ops', spaceType: 'SPACE' };
const replyOf = res => res.body.hostAppDataAction.chatDataAction.createMessageAction.message.text;
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

describe('Google Chat app mode inbound (GO6 §10.1)', () => {
  it("forwards only the binding account's own messages to its events topic, charged provider_event", async () => {
    await event('alice', { appCommandPayload: { appCommandMetadata: { appCommandId: 3 }, message: { argumentText: 'subscribe @alice/ops' }, space } });
    const before = await balance();
    const sent = await event('alice', { messagePayload: { space, message: { name: 'spaces/SPACE1/messages/abc.1', text: '@devicebasedauth.org deploy is done', argumentText: ' deploy is done\u0007' } } });
    expect(replyOf(sent)).toBe('Sent to your subetha.us events topic.');
    expect(await balance()).toBe(before - price('provider_event'));
    t += 1000; await runAlarms(env);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].url).toBe('https://subetha.us/@alice/chat');
    const { payload } = await verifySiteEvent(deliveries[0].body, { jwks: jwks(env), issuer: ORIGIN, account: 'alice', now: Math.floor(t / 1000) });
    expect(payload).toMatchObject({ type: 'google.event', data: { source: 'chat_app', event: 'chat.message', space: 'spaces/SPACE1', message: 'spaces/SPACE1/messages/abc.1', text: 'deploy is done' } });

    // Bob is in the space too, but his account did not bind it.
    const other = await event('bob', { messagePayload: { space, message: { text: 'hello', argumentText: 'hello' } } });
    expect(replyOf(other)).toMatch(/Only messages from the devicebasedauth.org account that ran \/subetha subscribe/);
    t += 1000; await runAlarms(env);
    expect(deliveries).toHaveLength(1);
  });

  it('says how to turn events on when the owner has not chosen google.event, and charges nothing', async () => {
    await call(env, 'POST', '/api/v1/joined/events', { auth: 'alice', body: { topic: '@me/chat', sources: { 'devicebasedauth.org': ['google.link_failed'] }, budget_microdollars_per_month: 100_000 } });
    await event('alice', { appCommandPayload: { appCommandMetadata: { appCommandId: 3 }, message: { argumentText: 'subscribe @alice/ops' }, space } });
    const before = await balance();
    expect(replyOf(await event('alice', { messagePayload: { space, message: { text: 'hi', argumentText: 'hi' } } }))).toMatch(/turn on devicebasedauth.org events with google.event/);
    expect(await balance()).toBe(before);
  });

  it('keeps long messages within a site event', async () => {
    await event('alice', { appCommandPayload: { appCommandMetadata: { appCommandId: 3 }, message: { argumentText: 'subscribe @alice/ops' }, space } });
    await event('alice', { messagePayload: { space, message: { argumentText: '"é\n'.repeat(3000) } } });
    t += 1000; await runAlarms(env);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0].body.length).toBeLessThanOrEqual(4096);
  });
});

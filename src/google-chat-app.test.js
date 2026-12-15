import { describe, it, expect, beforeEach } from 'vitest';
import { generateKeyPair, exportPublicJwk } from '../packages/verify/src/jose.js';
import { signJwt } from '../packages/verify/src/jwt.js';
import { clearIssuerKeys } from './services/oidc-keys.js';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { forgetChatAppToken, cleanChatMessage, CHAT_BOT_SCOPE } from './services/google-chat-app.js';
import { price } from './utils/pricing.js';

// task B16 GO6 (todo/google_integration.md §10.1): subetha's Google Chat `app` mode. A linked
// person's /subetha subscribe binds the space; credentials holding dba:chat:send for that space
// post into it as the devicebasedauth.org Chat app, keyless through workload identity federation.

const SA = 'chat-app@dba-operator.iam.gserviceaccount.com';
const TARGET = { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-prov', service_account: SA };
let env; let sts; let chat; let headers; let aliceToken;

async function googleSigner() {
  const pair = await generateKeyPair(false);
  const jwk = { ...(await exportPublicJwk(pair.publicKey)), kid: 'goog-chat-1', alg: 'ES256', use: 'sig' };
  const fetcher = async url => {
    const s = String(url);
    if (s === 'https://accounts.google.com/.well-known/openid-configuration') return Response.json({ issuer: 'https://accounts.google.com', jwks_uri: 'https://www.googleapis.com/oauth2/v3/certs' });
    if (s === 'https://www.googleapis.com/oauth2/v3/certs') return Response.json({ keys: [jwk] });
    return null;
  };
  const sign = claims => { const now = Math.floor(Date.now() / 1000); return signJwt({ alg: 'ES256', kid: jwk.kid, typ: 'JWT' }, { iss: 'https://accounts.google.com', iat: now, exp: now + 300, ...claims }, pair.privateKey); };
  return { fetcher, sign };
}

beforeEach(async () => {
  clearIssuerKeys(); forgetChatAppToken();
  const google = await googleSigner();
  chat = { calls: [], answer: () => Response.json({ name: 'spaces/SPACE1/messages/m1' }) };
  const chatFetcher = async (url, init = {}) => {
    if (!String(url).startsWith('https://chat.googleapis.com/')) return null;
    chat.calls.push({ url: String(url), authorization: init.headers?.Authorization, body: JSON.parse(init.body) });
    return chat.answer();
  };
  env = await testEnv({ GOOGLE_CHAT_APP: JSON.stringify(TARGET), GOOGLE_WORKSPACE_ADDON_SERVICE_ACCOUNT: 'addon@gserviceaccount.com' });
  sts = fakeSts({ issuer: `${ORIGIN}/workload`, jwks: async () => (await call(env, 'GET', '/workload/jwks.json')).body });
  sts.rules.push({ provider: 'google', exact: 'dba:operator:google' });
  env.PROVIDER_FETCH = combineFetchers(google.fetcher, chatFetcher, sts.fetcher);
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
  const aud = `${env.APP_ORIGIN}/workspace-addon/event`;
  headers = { Authorization: `Bearer ${await google.sign({ aud, email: 'addon@gserviceaccount.com', email_verified: true, sub: 'sys-1' })}` };
  expect((await call(env, 'POST', '/api/v1/dev/identities', { auth: 'alice', body: { provider: 'google', instance: 'accounts.google.com', subject: '109876543210987654321', display: { email: 'alice@example.com' } } })).status).toBe(200);
  aliceToken = await google.sign({ aud, sub: '109876543210987654321', email: 'alice@example.com' });
});

const subscribe = (space, topic = '@alice/ops') => call(env, 'POST', '/workspace-addon/event', { headers, body: {
  authorizationEventObject: { userIdToken: aliceToken },
  chat: { appCommandPayload: { appCommandMetadata: { appCommandId: 3 }, message: { argumentText: `subscribe ${topic}` }, space: { name: `spaces/${space}`, displayName: 'Ops room', spaceType: 'SPACE' } } }
} });

async function asDevice(device, credential, space, body) {
  const path = `/api/v1/google/chat-app/spaces/${space}/messages`;
  for (let nonce = null, i = 0; ; i++) {
    const answer = await call(env, 'POST', path, { headers: await device.headers('POST', path, credential, nonce), body });
    nonce = answer.headers.get('DPoP-Nonce');
    if (!(answer.status === 401 && nonce && i < 3)) return answer;
  }
}

describe('Google Chat app mode (GO6 §10.1)', () => {
  it('binds a space with /subetha subscribe, then posts into it as the app for a space-scoped credential', async () => {
    const res = await subscribe('SPACE1');
    const card = res.body.hostAppDataAction.chatDataAction.createMessageAction.message.cardsV2[0];
    expect(card.card.sections[0].widgets[0].textParagraph.text).toContain('spaces/SPACE1');
    expect(card.card.sections[0].widgets[1].buttonList.buttons[0].onClick.openLink.url).toBe('https://subetha.us/?topic=%40alice%2Fops&chat_space=SPACE1');
    expect((await call(env, 'GET', '/api/v1/google/chat-app/spaces', { auth: 'alice' })).body.spaces).toMatchObject([{ id: 'SPACE1', space: 'spaces/SPACE1', name: 'Ops room', kind: 'space' }]);

    const device = await newDevice();
    const credential = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:chat:send'], resources: ['SPACE1'] }] })).approve.body.credential;
    const sent = await asDevice(device, credential, 'SPACE1', { text: 'Door opened <users/all>', thread: { threadKey: 'ops' } });
    expect(sent.status).toBe(200);
    expect(sent.body).toMatchObject({ name: 'spaces/SPACE1/messages/m1', space: 'spaces/SPACE1', cost_microdollars: price('provider_proxy') });
    expect(chat.calls[0].url).toBe('https://chat.googleapis.com/v1/spaces/SPACE1/messages?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD');
    expect(chat.calls[0].authorization).toMatch(/^Bearer google-sa/);
    expect(chat.calls[0].body).toEqual({ text: 'Door opened <​users/all>', thread: { threadKey: 'ops' } });
    // The app's token is exchanged once and cached.
    expect((await asDevice(device, credential, 'SPACE1', { text: 'again' })).status).toBe(200);
    expect(sts.calls.filter(c => c.provider === 'google').length).toBeLessThanOrEqual(1);

    // Another space: not in the credential's grant, and not bound.
    expect((await asDevice(device, credential, 'SPACE2', { text: 'x' })).body.code).toBe('insufficient_scope');
    expect((await call(env, 'POST', '/api/v1/google/chat-app/spaces/SPACE2/messages', { auth: 'alice', body: { text: 'x' } })).body.code).toBe('chat_space_not_bound');
    expect(chat.calls).toHaveLength(2);
  });

  it('forgets the binding when Google says the app left the space, and charges nothing then', async () => {
    await subscribe('SPACE1');
    chat.answer = () => Response.json({ error: { code: 404, status: 'NOT_FOUND' } }, { status: 404 });
    const before = (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;
    expect((await call(env, 'POST', '/api/v1/google/chat-app/spaces/SPACE1/messages', { auth: 'alice', body: { text: 'hi' } })).body.code).toBe('chat_app_not_in_space');
    expect((await call(env, 'GET', '/api/v1/google/chat-app/spaces', { auth: 'alice' })).body.spaces).toEqual([]);
    expect((await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars).toBe(before);
  });

  it('does not let one account post into a space another account bound', async () => {
    await subscribe('SPACE1');
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'bob', body: { amount_microdollars: 1_000_000 } });
    expect((await call(env, 'POST', '/api/v1/google/chat-app/spaces/SPACE1/messages', { auth: 'bob', body: { text: 'hi' } })).body.code).toBe('chat_space_not_bound');
    expect(chat.calls).toHaveLength(0);
  });

  it('accepts only text, cards and a thread key', () => {
    expect(() => cleanChatMessage({ text: 'a', privateMessageViewer: { name: 'users/1' } })).toThrow(/Only text/);
    expect(() => cleanChatMessage({})).toThrow(/needs text or a card/);
    expect(cleanChatMessage({ cardsV2: [{ cardId: 'c', card: {} }] })).toEqual({ cardsV2: [{ cardId: 'c', card: {} }] });
    expect(CHAT_BOT_SCOPE).toBe('https://www.googleapis.com/auth/chat.bot');
  });

  it('stays off with the flag', async () => {
    const off = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ google_chat_app: false }) });
    expect((await call(off, 'GET', '/api/v1/google/chat-app/spaces', { auth: 'alice' })).status).toBe(503);
  });
});

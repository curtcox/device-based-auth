import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeJws, exportPublicJwk, generateKeyPair, jwkThumbprint } from './jose.js';
import { issuerSigner, jwksFor, signCredential, signStatusList } from './issuer.js';
import { setBit } from './status-list.js';
import { createVerifier } from './verifier.js';
import { deviceKeyId } from './device-key.js';
import { ReplayCacheDO, durableReplayCache } from './replay-do.js';
import { createMessage, isAddressee, verifyMessage, MESSAGE_MAX_LIFE } from './message.js';
import { MemoryStorage } from '../../../test-utils/storage.js';

const read = name => JSON.parse(readFileSync(new URL(`../../../spec/vectors/${name}.json`, import.meta.url)));
describe('device message vectors', () => {
  const credential = decodeJws(read('credentials').credentials.find(c => c.name === 'valid credential').jws).payload;
  it.each(read('messages').cases.map(c => [c.name, c]))('%s', async (_, { message, names, now, expected }) => {
    expect(await verifyMessage(message, { credential, names, now }).then(() => ({ valid: true }), e => ({ valid: false, code: e.code }))).toEqual(expected);
  });
});

const ISSUER = 'https://devicebasedauth.org'; const NOW = 1795017600;
const ROLE = 'role:role_PortalMonitors1';
let device; let signer; let jwks; let now; let online;
const answers = { ok: true, status: 200 };
async function credentialWith(grants, extra = {}) {
  return signCredential({ iss: ISSUER, sub: 'dev_ABCDEFGH12', acct: 'acct_1', aud: ['portal.example'], cid: 'crd_ABCDEFGH12', jti: 'crd_ABCDEFGH12.1', iat: NOW, nbf: NOW, exp: NOW + 86400, cnf: { jkt: device.jkt }, grants, status: { status_list: { idx: 5, uri: `${ISSUER}/status/v1/lists/0` } }, ver: 1, ...extra }, signer);
}
const list = async (idx = 9) => signStatusList({ uri: `${ISSUER}/status/v1/lists/0`, bytes: setBit(new Uint8Array(2), idx), issuer: ISSUER, now: NOW }, signer);
let revoked;
const receiver = (options = {}) => createVerifier({ audience: 'portal.example', names: [ROLE], now: () => now, fetch: async (url, init) => {
  if (String(url).endsWith('/jwks.json')) return { ...answers, json: async () => jwks };
  if (String(url).endsWith('/authorize')) { online.push(JSON.parse(init.body)); return { ...answers, json: async () => ({ allow: true, code: 'ok', reasons: [] }) }; }
  return { ...answers, text: async () => list(revoked) };
}, ...options });
const say = (credential, extra = {}) => createMessage({ ...device, credential, act: 'portal:login:request', res: 'device:x', to: ROLE, now, ...extra });

beforeEach(async () => {
  const pair = await generateKeyPair(false); const publicJwk = await exportPublicJwk(pair.publicKey);
  device = { privateKey: pair.privateKey, publicJwk, jkt: await jwkThumbprint(publicJwk) };
  const key = await generateKeyPair(true); const issuerKey = { kid: 'k1', jwk: await crypto.subtle.exportKey('jwk', key.privateKey) };
  signer = await issuerSigner(issuerKey); jwks = jwksFor([issuerKey]); now = NOW; online = []; revoked = 9;
});

it('allows what the sender was granted, once, for as long as the message lives', async () => {
  const credential = await credentialWith([{ actions: ['portal:login:request'], resources: ['device:x'] }]);
  const verifier = receiver();
  const message = await say(credential, { body: { browser: 'Firefox' } });
  expect(await verifier.verifyMessage(message, credential)).toMatchObject({ allow: true, status: 200, action: 'portal:login:request', resource: 'device:x', from: deviceKeyId(device.jkt), account: 'acct_1', claims: { to: ROLE, body: { browser: 'Firefox' } } });
  // Longer than a DPoP proof is remembered, and still within the message's life.
  for (now of [NOW, NOW + 300, NOW + MESSAGE_MAX_LIFE + 60]) expect(await verifier.verifyMessage(message, credential)).toMatchObject({ allow: false, status: 401, code: 'replayed_message' });
  now += 1;
  expect((await verifier.verifyMessage(message, credential)).code).toBe('stale_message');
});

it('refuses what was not granted, another addressee, and a revoked sender', async () => {
  const credential = await credentialWith([{ actions: ['portal:login:request'], resources: ['device:x'] }]);
  expect(await receiver().verifyMessage(await say(credential, { act: 'portal:sign-in' }), credential)).toMatchObject({ allow: false, status: 403, code: 'forbidden', action: 'portal:sign-in' });
  expect((await receiver().verifyMessage(await say(credential, { res: 'device:y' }), credential)).code).toBe('forbidden');
  expect((await receiver({ names: [] }).verifyMessage(await say(credential), credential)).code).toBe('wrong_addressee');
  expect((await receiver({ audience: 'cronly.org' }).verifyMessage(await say(credential), credential)).code).toBe('wrong_audience');
  revoked = 5;
  expect(await receiver().verifyMessage(await say(credential), credential)).toMatchObject({ allow: false, status: 401, code: 'revoked' });
  expect(() => receiver({ names: ['laptop'] })).toThrow('names');
});

it('is not the site whose actions it checks, unless it says so', async () => {
  const credential = await credentialWith([{ actions: ['portal:login:request'] }]);
  const message = await say(credential, { to: 'portal.example' });
  expect((await receiver().verifyMessage(message, credential)).code).toBe('wrong_addressee');
  expect((await receiver({ names: undefined }).verifyMessage(message, credential)).allow).toBe(true);
  expect((await receiver({ names: ['portal.example', ROLE] }).verifyMessage(message, credential)).allow).toBe(true);
  expect(() => receiver({ names: ['cronly.org'] })).toThrow('names');
});

it('never passes a rule about where the sender is: a relay says nothing about that', async () => {
  const credential = await credentialWith([{ actions: ['portal:login:request'], where: { source: 'network', countries: ['US'] } }]);
  expect((await receiver().verifyMessage(await say(credential), credential)).allow).toBe(false);
});

it('sends an online-only grant to devicebasedauth.org with the same message', async () => {
  const credential = await credentialWith([{ actions: ['portal:login:request'], require: { online: true } }]);
  const verifier = receiver({ online: { apiKey: 'dbak_test' } });
  const message = await say(credential);
  expect(await verifier.verifyMessage(message, credential)).toMatchObject({ allow: false, code: 'online_required' });
  expect(await verifier.verifyMessageOnline(message, credential)).toMatchObject({ allow: true, status: 200, claims: { to: ROLE } });
  expect(online).toEqual([{ credential, message, action: 'portal:login:request', resource: 'device:x', audience: 'portal.example' }]);
});

it('remembers messages across isolates with the replay object, longer than proofs', async () => {
  const object = new ReplayCacheDO({ storage: new MemoryStorage() });
  const namespace = { idFromName: n => n, get: () => ({ fetch: (url, init) => object.fetch(new Request(url, init)) }) };
  const credential = await credentialWith([{ actions: ['portal:login:request'] }]);
  const message = await say(credential);
  const isolate = () => receiver({ replay: durableReplayCache(namespace) });
  expect((await isolate().verifyMessage(message, credential)).allow).toBe(true);
  now = NOW + 600;
  expect((await isolate().verifyMessage(message, credential)).code).toBe('replayed_message');
});

it('signs only well-formed messages', async () => {
  const credential = await credentialWith([{ actions: ['portal:*'] }]);
  for (const extra of [{ act: 'portal:*' }, { to: 'device:laptop' }, { ttl: 601 }, { ttl: 0 }, { jti: 'short' }, { body: 1, body_sha256: 'A'.repeat(43) }, { body: 'x'.repeat(20000) }]) await expect(say(credential, extra)).rejects.toMatchObject({ code: 'invalid_message' });
  expect(['portal.example', `device:${deviceKeyId('A'.repeat(43))}`, ROLE].every(isAddressee)).toBe(true);
  expect(['', 'Portal', 'role:x', 'device:', null].some(isAddressee)).toBe(false);
});

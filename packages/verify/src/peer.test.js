import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { decodeJws, exportPublicJwk, generateKeyPair, jwkThumbprint, signJws } from './jose.js';
import { issuerSigner, jwksFor, signCredential, signStatusList } from './issuer.js';
import { setBit } from './status-list.js';
import { createVerifier } from './verifier.js';
import { createProof } from './credential.js';
import { deviceKeyId } from './device-key.js';
import { ROLE_TYP } from './roles.js';
import { createPeer, createPeerProof, createServerProof, verifyPeerProof, verifyServerProof } from './peer.js';

const read = name => JSON.parse(readFileSync(new URL(`../../../spec/vectors/${name}.json`, import.meta.url)));
describe('peer proof vectors', () => {
  const credential = decodeJws(read('credentials').credentials.find(c => c.name === 'valid credential').jws).payload;
  it.each(read('peers').cases.map(c => [c.name, c]))('%s', async (_, { proof, expect: asked, now, expected }) => {
    expect(await verifyPeerProof(proof, { credential, ...asked, now }).then(() => ({ valid: true }), e => ({ valid: false, code: e.code }))).toEqual(expected);
  });
});

const ISSUER = 'https://devicebasedauth.org'; const NOW = 1795017600; const ROLE = 'role_PortalMonitors1';
const answers = { ok: true, status: 200 };
let signer; let jwks; let now; let revoked; let members; let verifier; let portal; let laptop; let next;
async function device(grants) {
  const pair = await generateKeyPair(false); const publicJwk = await exportPublicJwk(pair.publicKey); const jkt = await jwkThumbprint(publicJwk);
  const idx = next++; const cid = `crd_ABCDEFGH${idx}0`;
  const credential = await signCredential({ iss: ISSUER, sub: `dev_ABCDEFGH${idx}0`, acct: 'acct_1', aud: ['portal.example'], cid, jti: `${cid}.1`, iat: NOW, nbf: NOW, exp: NOW + 86400, cnf: { jkt }, grants, status: { status_list: { idx, uri: `${ISSUER}/status/v1/lists/0` } }, ver: 1 }, signer);
  return { privateKey: pair.privateKey, publicJwk, credential, name: `device:${deviceKeyId(jkt)}`, idx };
}
beforeEach(async () => {
  const key = await generateKeyPair(true); const issuerKey = { kid: 'k1', jwk: await crypto.subtle.exportKey('jwk', key.privateKey) };
  signer = await issuerSigner(issuerKey); jwks = jwksFor([issuerKey]); now = NOW; revoked = 7; next = 1;
  portal = await device([{ actions: ['portal:serve'] }]); laptop = await device([{ actions: ['portal:sign-in'] }]);
  members = [portal.name.slice(7)];
  verifier = createVerifier({ audience: 'portal.example', now: () => now, jwksTtl: 0, fetch: async url => {
    if (String(url).endsWith('/jwks.json')) return { ...answers, json: async () => jwks };
    if (String(url).includes('/roles/')) {
      if (!members) return { ok: false, status: 503 };
      const payload = { iss: ISSUER, sub: String(url), id: ROLE, ver: 1, iat: NOW, exp: NOW + 86400, max_members: 1, members };
      return { ...answers, text: () => signJws({ typ: ROLE_TYP, kid: signer.kid }, payload, signer.key) };
    }
    return { ...answers, text: async () => signStatusList({ uri: `${ISSUER}/status/v1/lists/0`, bytes: setBit(new Uint8Array(2), revoked), issuer: ISSUER, now: NOW }, signer) };
  } });
});
const IS_PORTAL = { names: [`role:${ROLE}`] }; const MAY_SIGN_IN = { action: 'portal:sign-in' };
const side = (who, expected, extra = {}) => createPeer({ verifier, ...who, expect: expected, now: () => now, ...extra });
async function handshake(a, b) {
  const answer = await b.answer(a.hello()); const seen = await a.finish(answer);
  return { answer, seen, accepted: seen.allow ? await b.accept(seen.finish) : null };
}

describe('two devices', () => {
  it('learn which device the other is, and that it may do what it came for', async () => {
    const { seen, accepted } = await handshake(side(laptop, IS_PORTAL), side(portal, MAY_SIGN_IN));
    expect(seen).toMatchObject({ allow: true, code: 'ok', from: portal.name.slice(7), account: 'acct_1' });
    expect(accepted).toMatchObject({ allow: true, code: 'ok', from: laptop.name.slice(7), grant_index: 0 });
  });

  it('are refused when they are someone else, may not do it, or are revoked', async () => {
    const stranger = await device([{ actions: ['portal:login:request'] }]);
    expect((await handshake(side(stranger, IS_PORTAL), side(portal, MAY_SIGN_IN))).accepted).toMatchObject({ allow: false, status: 403, code: 'forbidden', from: stranger.name.slice(7) });
    const fake = await handshake(side(laptop, IS_PORTAL), side(stranger, MAY_SIGN_IN));
    expect(fake.seen).toMatchObject({ allow: false, code: 'wrong_peer' });
    expect(fake.seen.finish).toBeUndefined();
    expect((await handshake(side(laptop, { names: [portal.name] }), side(portal, MAY_SIGN_IN))).accepted.allow).toBe(true);
    revoked = laptop.idx; now += 901;
    expect((await handshake(side(laptop, IS_PORTAL), side(portal, MAY_SIGN_IN))).accepted ?? {}).toMatchObject({ code: 'revoked' });
  });

  it('say so when the role cannot be read', async () => {
    members = null;
    expect((await handshake(side(laptop, IS_PORTAL), side(portal, MAY_SIGN_IN))).seen).toMatchObject({ allow: false, status: 503, code: 'role_unavailable' });
  });

  it('refuse proofs replayed, sent back, or carried to another conversation', async () => {
    const [b, again] = [side(portal, MAY_SIGN_IN), side(portal, MAY_SIGN_IN)];
    const { seen } = await handshake(side(laptop, IS_PORTAL), b);
    await again.answer(side(laptop, IS_PORTAL).hello());
    expect((await again.accept(seen.finish)).code).toBe('wrong_challenge');
    // In the middle: a device answers as the portal with what the portal told somebody else.
    const thief = await device([{ actions: ['portal:sign-in'] }]); const waiting = side(laptop, IS_PORTAL);
    const stolen = await side(portal, MAY_SIGN_IN).answer({ ...waiting.hello(), from: thief.name });
    expect((await waiting.finish(stolen)).code).toBe('wrong_addressee');
    // A finish from another device than the one that said hello.
    const open = side(portal, MAY_SIGN_IN); const answer = await open.answer(side(laptop, IS_PORTAL).hello());
    const proof = await createPeerProof({ ...thief, use: 'finish', to: portal.name, peer_chal: decodeJws(answer.proof).payload.chal, now });
    expect((await open.accept({ credential: thief.credential, proof })).code).toBe('wrong_peer');
  });

  it('never accept themselves', async () => {
    const mine = side(portal, MAY_SIGN_IN); const hello = mine.hello();
    await expect(side(portal, MAY_SIGN_IN).answer(hello)).rejects.toMatchObject({ code: 'own_device' });
    const reflected = { credential: portal.credential, proof: await createPeerProof({ ...portal, use: 'answer', to: portal.name, peer_chal: hello.chal, chal: 'x'.repeat(43), now }) };
    expect((await mine.finish(reflected)).code).toBe('own_device');
  });

  it('agree on the channel when one is named', async () => {
    const on = binding => ({ binding });
    expect((await handshake(side(laptop, IS_PORTAL, on('c1')), side(portal, MAY_SIGN_IN, on('c1')))).accepted.allow).toBe(true);
    expect((await handshake(side(laptop, IS_PORTAL, on('c1')), side(portal, MAY_SIGN_IN, on('c2')))).seen.code).toBe('wrong_channel');
    expect((await handshake(side(laptop, IS_PORTAL), side(portal, MAY_SIGN_IN, on('c2')))).seen.code).toBe('wrong_channel');
  });

  it('must say what they expect, and use each side once', async () => {
    for (const wrong of [undefined, {}, { names: [] }, { names: ['portal.example'] }, { action: 'portal:*' }]) expect(() => side(laptop, wrong)).toThrow(/expect/);
    const a = side(laptop, IS_PORTAL); a.hello();
    expect(() => a.hello()).toThrow(/new peer/);
    await expect(a.accept({})).rejects.toThrow(/new peer/);
    expect((await a.finish({ credential: 'x' })).code).toBe('invalid_peer_proof');
    await expect(side(portal, MAY_SIGN_IN).answer({ from: laptop.name, chal: 'short' })).rejects.toMatchObject({ code: 'invalid_peer_proof' });
  });
});

describe('a server over HTTP', () => {
  const url = 'https://portal.example/session?next=1';
  it('proves which device answered this request', async () => {
    const dpop = await createProof({ ...laptop, method: 'POST', url, now });
    const signed = await createProof({ ...laptop, method: 'POST', url, credential: laptop.credential, now });
    const auth = await verifier.authenticateRequest(new Request(url, { method: 'POST', headers: { Authorization: `DBA ${laptop.credential}`, DPoP: signed } }));
    expect(auth.ok).toBe(true);
    const headers = new Headers(await createServerProof({ ...portal, auth, url, now }));
    const check = (extra = {}) => verifyServerProof(extra.headers ?? headers, { verifier, credential: laptop.credential, dpop: signed, url, expect: IS_PORTAL, now, ...extra });
    expect(await check()).toMatchObject({ allow: true, from: portal.name.slice(7) });
    expect((await check({ dpop })).code).toBe('wrong_challenge');
    expect((await check({ url: 'https://portal.example/other' })).code).toBe('wrong_channel');
    expect((await check({ credential: portal.credential })).code).toBe('wrong_addressee');
    expect((await check({ headers: new Headers() })).code).toBe('server_proof_required');
    expect((await check({ expect: { names: [laptop.name] } })).code).toBe('wrong_peer');
  });
});

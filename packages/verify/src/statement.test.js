import { describe, it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk, jwkThumbprint, signJws, b64u } from './jose.js';
import { issuerSigner, jwksFor, signCredential, signStatusList } from './issuer.js';
import { setBit } from './status-list.js';
import { createVerifier } from './verifier.js';
import { createStatement, verifyStatement, STATEMENT_TYP } from './statement.js';

const ISSUER = 'https://devicebasedauth.org';
const NOW = 1795017600;
async function device() {
  const pair = await generateKeyPair(false);
  const jwk = await exportPublicJwk(pair.publicKey);
  return { privateKey: pair.privateKey, publicJwk: jwk, jkt: await jwkThumbprint(jwk) };
}
const credentialFor = dev => ({ iss: ISSUER, sub: 'dev_ABCDEFGH12', acct: 'acct_1', aud: ['notjustme.us', 'hashbin.org'], cid: 'crd_ABCDEFGH12', jti: 'crd_ABCDEFGH12.1', iat: NOW, nbf: NOW, exp: NOW + 86400, cnf: { jkt: dev.jkt }, grants: [{ actions: ['notjustme:approve'] }], status: { status_list: { idx: 5, uri: `${ISSUER}/status/v1/lists/0` } }, ver: 1 });
const approval = { typ: 'notjustme-approval/1', request: 'q0R3x7', answer: 'approve', jti: 'r-1' };
const code = promise => promise.then(() => 'ok', e => e.code);

describe('device statements (spec/credential.md §10)', () => {
  it('signs a caller payload that verifies against the credential', async () => {
    const dev = await device(); const credential = credentialFor(dev);
    const jws = await createStatement({ ...dev, credential, aud: 'notjustme.us', payload: approval, now: NOW });
    const { header, payload } = await verifyStatement(jws, { credential, audience: 'notjustme.us', now: NOW + 10 });
    expect(header).toMatchObject({ typ: STATEMENT_TYP, alg: 'ES256', cid: credential.cid });
    expect(payload).toEqual({ ...approval, aud: 'notjustme.us', iat: NOW });
  });
  it('refuses to sign for an audience the credential lacks, or a conflicting aud', async () => {
    const dev = await device(); const credential = credentialFor(dev);
    expect(await code(createStatement({ ...dev, credential, aud: 'cronly.org', payload: approval }))).toBe('audience_not_granted');
    expect(await code(createStatement({ ...dev, credential, aud: 'notjustme.us', payload: { aud: 'hashbin.org' } }))).toBe('invalid_payload');
    expect(await code(createStatement({ ...dev, credential, aud: 'notjustme.us', payload: ['x'] }))).toBe('invalid_payload');
    expect(await code(createStatement({ ...dev, credential, aud: 'notjustme.us', payload: { big: 'x'.repeat(20000) } }))).toBe('invalid_payload');
  });
  it('fails closed on the wrong key, credential, audience, time and type', async () => {
    const dev = await device(); const other = await device(); const credential = credentialFor(dev);
    const jws = await createStatement({ ...dev, credential, aud: 'notjustme.us', payload: approval, now: NOW });
    const check = (statement, extra = {}) => code(verifyStatement(statement, { credential, audience: 'notjustme.us', now: NOW, ...extra }));
    expect(await check(jws)).toBe('ok');
    expect(await check(await createStatement({ ...other, credential, aud: 'notjustme.us', now: NOW }))).toBe('key_mismatch');
    expect(await check(jws, { credential: { ...credential, cid: 'crd_OTHER00001' } })).toBe('wrong_credential');
    expect(await check(jws, { audience: 'hashbin.org' })).toBe('wrong_audience');
    expect(await check(jws, { credential: { ...credential, aud: ['hashbin.org'] } })).toBe('wrong_audience');
    expect(await check(jws, { now: NOW + 361 })).toBe('stale_statement');
    expect(await check(jws, { now: NOW + 3600, maxAgeSeconds: 3600 })).toBe('ok');
    expect(await check(jws, { now: NOW - 61 })).toBe('stale_statement');
    const [h, , s] = jws.split('.');
    expect(await check(`${h}.${b64u(JSON.stringify({ ...approval, answer: 'deny', aud: 'notjustme.us', iat: NOW }))}.${s}`)).toBe('invalid_signature');
    expect(await check(await signJws({ typ: 'dpop+jwt', cid: credential.cid, jwk: dev.publicJwk }, { aud: 'notjustme.us', iat: NOW }, dev.privateKey))).toBe('wrong_type');
    expect(await check(await signJws({ typ: STATEMENT_TYP, cid: credential.cid }, { aud: 'notjustme.us', iat: NOW }, dev.privateKey))).toBe('invalid_statement');
    expect(await check(await signJws({ typ: STATEMENT_TYP, cid: credential.cid, jwk: dev.publicJwk }, { aud: ['notjustme.us'], iat: NOW }, dev.privateKey))).toBe('invalid_statement');
    expect(await check('not-a-jws')).toBe('invalid_format');
  });
  it('checks the credential and its revocation through createVerifier', async () => {
    const pair = await generateKeyPair(true);
    const key = { kid: 'k1', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
    const signer = await issuerSigner(key);
    const dev = await device();
    const credential = await signCredential(credentialFor(dev), signer);
    const uri = `${ISSUER}/status/v1/lists/0`;
    let bits = new Uint8Array(1);
    const fetch = async url => url.endsWith('/.well-known/jwks.json') ? Response.json(jwksFor([key])) : new Response(await signStatusList({ uri, bytes: bits, issuer: ISSUER, now: NOW }, signer));
    const statement = await createStatement({ ...dev, credential, aud: 'notjustme.us', payload: approval, now: NOW });
    const verified = await createVerifier({ audience: 'notjustme.us', fetch, now: () => NOW + 5 }).verifyStatement(statement, credential);
    expect(verified.statement.payload.answer).toBe('approve');
    expect(verified.credential.payload.cid).toBe('crd_ABCDEFGH12');
    expect(await code(createVerifier({ audience: 'hashbin.org', fetch, now: () => NOW + 5 }).verifyStatement(statement, credential))).toBe('wrong_audience');
    bits = setBit(new Uint8Array(1), 5);
    expect(await code(createVerifier({ audience: 'notjustme.us', fetch, now: () => NOW + 5 }).verifyStatement(statement, credential))).toBe('revoked');
  });
});

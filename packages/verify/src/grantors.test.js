import { describe, it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk, jwkThumbprint } from './jose.js';
import { createProof } from './credential.js';
import { issuerSigner, jwksFor, signCredential, signStatusList } from './issuer.js';
import { createVerifier } from './verifier.js';
import { grantorAccounts, acceptsGrantor } from './grantors.js';
import { createStatement } from './statement.js';

const ISSUER = 'https://devicebasedauth.org';
const NOW = 1795017600;

describe('grantorAccounts', () => {
  it('reads every form of grantable_by, failing closed on one it cannot read', () => {
    expect(grantorAccounts({ owner: 'alice' })).toBeNull();
    expect(grantorAccounts({ owner: 'alice', grantable_by: null })).toBeNull();
    expect(grantorAccounts({ owner: 'alice', grantable_by: 'any' })).toBeNull();
    expect(grantorAccounts({ owner: 'alice', grantable_by: 'owner' })).toEqual(['alice']);
    expect(grantorAccounts({ owner: 'alice', grantable_by: ['bob', 'alice'] })).toEqual(['alice', 'bob']);
    expect(grantorAccounts({ owner: 'alice', grantable_by: 'everyone?' })).toEqual(['alice']);
    expect(acceptsGrantor({ owner: 'alice', grantable_by: ['bob'] }, 'bob')).toBe(true);
    expect(acceptsGrantor({ owner: 'alice', grantable_by: ['bob'] }, 'carol')).toBe(false);
  });
});

describe('verifier accounts', () => {
  async function setup({ acct = 'acct_bob', record, accounts } = {}) {
    const pair = await generateKeyPair(true);
    const key = { kid: 'test-1', jwk: await crypto.subtle.exportKey('jwk', pair.privateKey) };
    const signer = await issuerSigner(key);
    const devPair = await generateKeyPair(false);
    const publicJwk = await exportPublicJwk(devPair.publicKey);
    const dev = { privateKey: devPair.privateKey, publicJwk, jkt: await jwkThumbprint(publicJwk) };
    const uri = `${ISSUER}/status/v1/lists/0`;
    const credential = await signCredential({ iss: ISSUER, sub: 'dev_ABCDEFGH12', acct, aud: ['portal.example'], cid: 'crd_ABCDEFGH12', jti: 'crd_ABCDEFGH12.1', iat: NOW, nbf: NOW, exp: NOW + 86400, cnf: { jkt: dev.jkt }, grants: [{ actions: ['portal:sign-in'] }], status: { status_list: { idx: 5, uri } }, ver: 1 }, signer);
    const list = await signStatusList({ uri, bytes: new Uint8Array(1), issuer: ISSUER, now: NOW }, signer);
    const fetch = async url => {
      if (url.endsWith('/.well-known/jwks.json')) return Response.json(jwksFor([key]));
      if (url === uri) return new Response(list);
      if (url === `${ISSUER}/api/v1/audiences/portal.example`) return Response.json({ name: 'portal.example', owner: 'acct_alice', catalog: [{ action: 'portal:sign-in' }], ...record });
      return new Response('nope', { status: 404 });
    };
    const verifier = createVerifier({ audience: 'portal.example', fetch, now: () => NOW + 1, ...(record ? { catalog: true } : {}), ...(accounts ? { accounts } : {}) });
    const url = 'https://portal.example/login';
    const request = async () => new Request(url, { method: 'POST', headers: { Authorization: `DBA ${credential}`, DPoP: await createProof({ ...dev, method: 'POST', url, credential, now: NOW }) } });
    return { verifier, request, credential, dev };
  }
  const check = { action: 'portal:sign-in' };

  it('accepts any issuing account by default', async () => {
    const { verifier, request } = await setup({ record: {} });
    expect(await verifier.verifyRequest(await request(), check)).toMatchObject({ allow: true, account: 'acct_bob' });
  });

  it("applies the audience record's grantable_by when it loads the catalog", async () => {
    const owner = await setup({ record: { grantable_by: 'owner' } });
    expect(await owner.verifier.verifyRequest(await owner.request(), check)).toMatchObject({ allow: false, status: 403, code: 'grantor_not_accepted' });
    const listed = await setup({ record: { grantable_by: ['acct_bob'] } });
    expect(await listed.verifier.verifyRequest(await listed.request(), check)).toMatchObject({ allow: true });
    const ownCredential = await setup({ acct: 'acct_alice', record: { grantable_by: 'owner' } });
    expect(await ownCredential.verifier.verifyRequest(await ownCredential.request(), check)).toMatchObject({ allow: true });
  });

  it('takes a static list of accounts, and refuses statements from others too', async () => {
    const { verifier, request, credential, dev } = await setup({ accounts: ['acct_alice'] });
    expect(await verifier.verifyRequest(await request(), check)).toMatchObject({ allow: false, status: 403, code: 'grantor_not_accepted' });
    const statement = await createStatement({ ...dev, credential, aud: 'portal.example', payload: { answer: 'yes' }, now: NOW });
    await expect(verifier.verifyStatement(statement, credential)).rejects.toMatchObject({ code: 'grantor_not_accepted' });
    expect(() => createVerifier({ audience: 'portal.example', accounts: [] })).toThrow(/accounts/);
  });
});

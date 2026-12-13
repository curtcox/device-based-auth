import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, runAlarms } from '../test-utils/env.js';
import { makeRoot, signedChain, TEST_CA_OID } from '../test-utils/ca.js';
import { price } from './utils/pricing.js';
import { unseal } from './services/sealing.js';
import { pemCertificates } from './services/customer-ca.js';
import { parseCertificate } from './services/attestation.js';

// Task B6 CA2 (todo/customer_ca_mtls.md §3, §6): customer certificate authorities, from the CSR
// DBA answers to the chain the owner's PKI signed, and their deletion.

const DAY = 86400000;
let env; const realNow = Date.now; let t;
beforeEach(async () => {
  t = realNow(); Date.now = () => t;
  env = await testEnv();
  for (const who of ['alice', 'bob']) await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
});
afterEach(() => { Date.now = realNow; });

const create = (body = { label: 'Example Fleet' }, auth = 'alice') => call(env, 'POST', '/api/v1/cas', { auth, body });
const upload = (id, chain, auth = 'alice') => call(env, 'PUT', `/api/v1/cas/${id}/certificate`, { auth, body: { chain } });
const balance = async who => (await call(env, 'GET', '/api/v1/account', { auth: who })).body.balance_microdollars;
const auditTypes = async () => (await call(env, 'GET', '/api/v1/audit', { auth: 'alice' })).body.items.map(e => e.type);

describe('customer certificate authorities', () => {
  it('makes a key and CSR, takes the signed chain, lists, reads and deletes', async () => {
    const before = await balance('alice');
    const made = await create({ label: 'Example Fleet', subject: { cn: 'Fleet devices', o: 'Example' }, audiences: ['mqtt.example.com'] });
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(made.body).toMatchObject({ label: 'Example Fleet', state: 'pending', subject: { cn: 'Fleet devices', o: 'Example' }, audiences: ['mqtt.example.com'], chain: [], issued: 0, cost_microdollars: price('ca_create') });
    expect(made.body.id).toMatch(/^ca_[A-Z0-9]{26}$/);
    expect(made.body.csr).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----/);
    expect(JSON.stringify(made.body)).not.toMatch(/sealed|"d":/);
    expect(before - await balance('alice')).toBe(price('ca_create'));

    // The stored key is sealed to this account and CA, and is the key the CSR names.
    const stored = await env.ACCOUNTS.get('alice').storage.get(`ca:${made.body.id}`);
    const privateJwk = JSON.parse(new TextDecoder().decode(await unseal(env, { account: 'alice', gateId: made.body.id }, stored.sealed_key)));
    expect(privateJwk).toMatchObject({ kty: 'EC', crv: 'P-256', x: made.body.public_jwk.x, d: expect.any(String) });
    await expect(unseal(env, { account: 'bob', gateId: made.body.id }, stored.sealed_key)).rejects.toThrow();

    const root = await makeRoot();
    const chain = await signedChain(root, made.body);
    const active = await upload(made.body.id, chain);
    expect(active.status, JSON.stringify(active.body)).toBe(200);
    expect(active.body).toMatchObject({ state: 'active', cost_microdollars: price('ca_upload') });
    expect(active.body.chain.map(c => c.subject)).toEqual(['CN=Example Fleet (DBA)', 'CN=Example Fleet Root']);
    expect(active.body.not_after).toBe(Math.floor(parseCertificate(pemCertificates(chain)[0]).notAfter / 1000));

    expect((await call(env, 'GET', '/api/v1/cas', { auth: 'alice' })).body.items.map(c => [c.id, c.state])).toEqual([[made.body.id, 'active']]);
    expect((await call(env, 'GET', `/api/v1/cas/${made.body.id}`, { auth: 'alice' })).body.chain).toHaveLength(2);
    expect((await call(env, 'GET', `/api/v1/cas/${made.body.id}`, { auth: 'bob' })).status).toBe(404);
    expect((await upload(made.body.id, chain, 'bob')).status).toBe(404);

    // Renewal: the owner signs the same key again.
    const renewed = await upload(made.body.id, await signedChain(root, made.body, { notAfter: t + 730 * DAY }));
    expect(renewed.body.not_after).toBe(Math.floor((t + 730 * DAY) / 1000));

    expect((await call(env, 'DELETE', `/api/v1/cas/${made.body.id}`, { auth: 'alice' })).body).toMatchObject({ id: made.body.id, deleted: true });
    expect((await call(env, 'GET', `/api/v1/cas/${made.body.id}`, { auth: 'alice' })).body.code).toBe('unknown_ca');
    expect(await env.ACCOUNTS.get('alice').storage.get(`ca:${made.body.id}`)).toBeUndefined();
    expect(await auditTypes()).toEqual(expect.arrayContaining(['ca.created', 'ca.certificate_uploaded', 'ca.certificate_replaced', 'ca.deleted']));
  });

  it('refuses chains for another key, without CA:TRUE, or for server use only, and charges nothing for them', async () => {
    const made = (await create()).body;
    const other = (await create({ label: 'Other' })).body;
    const root = await makeRoot();
    const before = await balance('alice');
    const refused = async (chain, check) => {
      const answer = await upload(made.id, chain);
      expect(answer.status, JSON.stringify(answer.body)).toBe(400);
      expect(answer.body).toMatchObject({ code: 'ca_chain_invalid', check });
    };
    await refused(await signedChain(root, other), 'key');
    await refused(await signedChain(root, made, { ca: false }), 'constraints');
    await refused(await signedChain(root, made, { eku: [TEST_CA_OID.serverAuth] }), 'constraints');
    await refused(await signedChain(root, made, { notAfter: t + 3600000 }), 'validity');
    await refused('not pem', 'format');
    expect(await balance('alice')).toBe(before);
    expect((await call(env, 'GET', `/api/v1/cas/${made.id}`, { auth: 'alice' })).body.state).toBe('pending');
  });

  it('checks its input, bounds the number of CAs, and quotes a dry run', async () => {
    expect((await create({})).body.code).toBe('invalid_request');
    expect((await create({ label: 'x', audiences: ['Not A Domain'] })).body.code).toBe('invalid_request');
    expect((await create({ label: 'x', subject: { cn: 'c'.repeat(65) } })).body.code).toBe('invalid_request');
    expect((await call(env, 'GET', '/api/v1/cas/ca_nope', { auth: 'alice' })).status).toBe(404);
    const quote = await call(env, 'POST', '/api/v1/cas?dry_run=1', { auth: 'alice', body: { label: 'x' } });
    expect(quote.body).toMatchObject({ dry_run: true, price_microdollars: price('ca_create') });
    for (let i = 0; i < 10; i++) expect((await create({ label: `CA ${i}` })).status).toBe(200);
    expect((await create({ label: 'one more' })).body.code).toBe('too_many_cas');
  });

  it('needs the certificates scopes', async () => {
    const reader = (await call(env, 'POST', '/api/v1/keys', { auth: 'alice', body: { scopes: ['certificates:read'] } })).body.secret;
    expect((await call(env, 'GET', '/api/v1/cas', { auth: `ApiKey ${reader}` })).status).toBe(200);
    expect((await call(env, 'POST', '/api/v1/cas', { auth: `ApiKey ${reader}`, body: { label: 'x' } })).status).toBe(403);
  });

  it('deletes a CA a year after it was made when no certificate came, or a year after its certificate expired', async () => {
    await create({ label: 'Never signed' });
    const signed = (await create({ label: 'Signed' })).body;
    const root = await makeRoot();
    expect((await upload(signed.id, await signedChain(root, signed, { notAfter: t + 400 * DAY }))).status).toBe(200);
    t += 396 * DAY; await runAlarms(env);
    const left = (await call(env, 'GET', '/api/v1/cas', { auth: 'alice' })).body.items;
    expect(left.map(c => c.id)).toEqual([signed.id]);
    t += 5 * DAY;
    expect((await call(env, 'GET', `/api/v1/cas/${signed.id}`, { auth: 'alice' })).body.state).toBe('expired');
    t += 365 * DAY; await runAlarms(env);
    expect((await call(env, 'GET', '/api/v1/cas', { auth: 'alice' })).body.items).toEqual([]);
    expect(await auditTypes()).toContain('ca.expired_deleted');
  });
});

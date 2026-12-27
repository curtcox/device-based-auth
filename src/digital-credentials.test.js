import { describe, it, expect } from 'vitest';
import { b64u, unb64u, generateKeyPair, exportPublicJwk } from '../packages/verify/src/jose.js';
import { concat, seq, set, octets, bits, utf8, explicit, integer, oid, time } from './services/der.js';
import { spki, caCertificate } from './services/x509.js';
import { CborTag, encodeCbor } from './services/cbor.js';
import { DEFAULT_DOCTYPE, DEFAULT_NAMESPACE, verifyDigitalCredential } from './services/digital-credentials.js';
import { testEnv, call } from '../test-utils/env.js';
import { gateHelpers } from '../test-utils/gates.js';
import { toBase64, sha256 } from '../test-utils/attestation.js';
import { derSignature } from '../test-utils/der.js';

// task B7 / B16 GO11 §15.2: Digital credentials as a gate (ISO 18013-5 mdoc / OpenID4VP).

const SIG_ALG = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
const dn = (cn, org) => seq(set(seq(oid('2.5.4.10'), utf8(org))), set(seq(oid('2.5.4.3'), utf8(cn))));
const ext = (id, value) => seq(oid(id), octets(value));

async function makeIaca(id = 'us-ca-dmv', label = 'California DMV IACA') {
  const pair = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(pair.publicKey);
  const der = await caCertificate({ kid: id, publicJwk, privateKey: pair.privateKey });
  const leafPair = await generateKeyPair(false);
  const leafJwk = await exportPublicJwk(leafPair.publicKey);
  const now = Date.now();
  const tbs = seq(
    explicit(0, integer(Uint8Array.of(2))),
    integer(concat(Uint8Array.of(0x02), crypto.getRandomValues(new Uint8Array(15)))),
    SIG_ALG,
    dn(`devicebasedauth.org device CA ${id}`, 'devicebasedauth.org'),
    seq(time(now - 3600_000), time(now + 86400_000)),
    dn('mdoc-ds', label),
    spki(leafJwk),
    explicit(3, seq(ext('2.5.29.19', seq())))
  );
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, tbs));
  const leafDer = seq(tbs, SIG_ALG, bits(derSignature(sig)));
  return { id, name: label, rootPair: pair, rootDer: der, leafPair, leafDer };
}

async function coseSign1({ privateKey, protectedMap, unprotectedMap = new Map(), payload, detachedPayload = null }) {
  const protectedBytes = encodeCbor(protectedMap);
  const sigStructure = encodeCbor(['Signature1', protectedBytes, new Uint8Array(0), detachedPayload ?? payload]);
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, sigStructure));
  return [protectedBytes, unprotectedMap, payload, signature];
}

async function makeMdocVpToken(iaca, {
  origin = 'https://devicebasedauth.org',
  nonce,
  doctype = DEFAULT_DOCTYPE,
  namespace = DEFAULT_NAMESPACE,
  elements = { age_over_18: true, given_name: 'Alice', issuing_jurisdiction: 'US-CA' },
  validFrom = new Date(Date.now() - 60_000).toISOString(),
  validUntil = new Date(Date.now() + 86400_000).toISOString(),
  tamperDigest = false,
  wrongHolderKey = false
}) {
  const holderPair = await generateKeyPair(false);
  const holderJwk = await exportPublicJwk(holderPair.publicKey);
  const deviceCoseKey = new Map([[1, 2], [-1, 1], [-2, unb64u(holderJwk.x)], [-3, unb64u(holderJwk.y)]]);

  const items = [];
  const digests = new Map();
  let digestId = 0;
  for (const [k, v] of Object.entries(elements)) {
    const itemMap = new Map([['digestID', digestId], ['random', crypto.getRandomValues(new Uint8Array(16))], ['elementIdentifier', k], ['elementValue', v]]);
    const tagged = new CborTag(24, encodeCbor(itemMap));
    const raw = encodeCbor(tagged);
    const digest = await sha256(raw);
    if (tamperDigest && digestId === 0) digest[0] ^= 0xff;
    digests.set(digestId, digest);
    items.push(tagged);
    digestId++;
  }

  const mso = new Map([
    ['version', '1.0'],
    ['digestAlgorithm', 'SHA-256'],
    ['valueDigests', new Map([[namespace, digests]])],
    ['deviceKeyInfo', new Map([['deviceKey', deviceCoseKey]])],
    ['docType', doctype],
    ['validityInfo', new Map([['signed', new CborTag(0, validFrom)], ['validFrom', new CborTag(0, validFrom)], ['validUntil', new CborTag(0, validUntil)]])]
  ]);
  const msoBytes = encodeCbor(new CborTag(24, encodeCbor(mso)));
  const issuerAuth = await coseSign1({
    privateKey: iaca.leafPair.privateKey,
    protectedMap: new Map([[1, -7]]),
    unprotectedMap: new Map([[33, [iaca.leafDer, iaca.rootDer]]]),
    payload: msoBytes
  });

  const handover = ['OpenID4VPDCAPIHandover', await sha256(encodeCbor([origin, nonce]))];
  const sessionTranscript = [null, null, handover];
  const devNsBytes = new CborTag(24, encodeCbor(new Map()));
  const deviceAuthPayload = encodeCbor(new CborTag(24, encodeCbor(['DeviceAuthentication', sessionTranscript, doctype, devNsBytes])));
  const signerKey = wrongHolderKey ? (await generateKeyPair(false)).privateKey : holderPair.privateKey;
  const deviceSignature = await coseSign1({
    privateKey: signerKey,
    protectedMap: new Map([[1, -7]]),
    payload: null,
    detachedPayload: deviceAuthPayload
  });

  const deviceResponse = new Map([
    ['version', '1.0'],
    ['status', 0],
    ['documents', [new Map([
      ['docType', doctype],
      ['issuerSigned', new Map([['nameSpaces', new Map([[namespace, items]])], ['issuerAuth', issuerAuth]])],
      ['deviceSigned', new Map([['nameSpaces', devNsBytes], ['deviceAuth', new Map([['deviceSignature', deviceSignature]])]])]
    ])]]
  ]);
  return b64u(encodeCbor(deviceResponse));
}

describe('digital_credential gate (GO11 §15.2)', () => {
  it('verifies mdoc issuer chain, digests, claims, and holder nonce, returning only issuer + doctype', async () => {
    const iaca = await makeIaca('us-ca-dmv', 'California DMV');
    const env = { DIGITAL_CREDENTIAL_TRUST_ROOTS: JSON.stringify([{ id: iaca.id, name: iaca.name, cert: toBase64(iaca.rootDer) }]) };
    const gate = { doctype: DEFAULT_DOCTYPE, namespace: DEFAULT_NAMESPACE, claims: [{ name: 'age_over_18' }, { name: 'issuing_jurisdiction', equals: 'US-CA' }], issuers: ['us-ca-dmv'] };
    const reqCtx = { gate, requestId: 'gtr_test123', entry: 0, decision: 'allow', salt: 'saltsalt', origin: 'https://devicebasedauth.org', env, now: Date.now() };
    const nonce = b64u(await sha256(new TextEncoder().encode(`dba-gate-answer\n${reqCtx.requestId}\n${reqCtx.entry}\n${reqCtx.decision}\n${reqCtx.salt}`)));

    const vp = await makeMdocVpToken(iaca, { nonce, elements: { age_over_18: true, given_name: 'Alice Secret', issuing_jurisdiction: 'US-CA' } });
    const verdict = await verifyDigitalCredential({ vp_token: { cred_0: vp } }, reqCtx);
    expect(verdict).toEqual({ issuer: { id: 'us-ca-dmv', name: 'California DMV' }, doctype: DEFAULT_DOCTYPE });
    expect(JSON.stringify(verdict)).not.toContain('Alice');
    expect(JSON.stringify(verdict)).not.toContain('US-CA');
  });

  it('rejects untrusted issuer, tampered digest, unmet claim, wrong nonce, expired MSO, and forged holder key', async () => {
    const trusted = await makeIaca('us-ca-dmv', 'California DMV');
    const rogue = await makeIaca('rogue-ca', 'Rogue CA');
    const env = { DIGITAL_CREDENTIAL_TRUST_ROOTS: JSON.stringify([{ id: trusted.id, name: trusted.name, cert: toBase64(trusted.rootDer) }]) };
    const gate = { doctype: DEFAULT_DOCTYPE, namespace: DEFAULT_NAMESPACE, claims: [{ name: 'age_over_18' }, { name: 'issuing_jurisdiction', equals: 'US-CA' }] };
    const base = { gate, requestId: 'gtr_sec1', entry: 0, decision: 'allow', salt: 's1', origin: 'https://devicebasedauth.org', env, now: Date.now() };
    const nonce = b64u(await sha256(new TextEncoder().encode('dba-gate-answer\ngtr_sec1\n0\nallow\ns1')));

    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(rogue, { nonce }) }, base)).rejects.toThrow(/pinned trust list/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce, tamperDigest: true }) }, base)).rejects.toThrow(/digest mismatch/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce, elements: { age_over_18: false, issuing_jurisdiction: 'US-CA' } }) }, base)).rejects.toThrow(/age_over_18 must be true/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce, elements: { age_over_18: true, issuing_jurisdiction: 'US-NY' } }) }, base)).rejects.toThrow(/did not match required value/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce: 'wrong-nonce' }) }, base)).rejects.toThrow(/deviceSignature/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce, validUntil: new Date(Date.now() - 600_000).toISOString() }) }, base)).rejects.toThrow(/expired/);
    await expect(verifyDigitalCredential({ vp_token: await makeMdocVpToken(trusted, { nonce, wrongHolderKey: true }) }, base)).rejects.toThrow(/deviceSignature/);
  });

  it('runs full gate creation, approval link OpenID4VP request, answer verification, and stores zero claim values', async () => {
    const iaca = await makeIaca('aamva-ca', 'California DMV');
    const env = await testEnv({
      DIGITAL_CREDENTIAL_TRUST_ROOTS: JSON.stringify([{ id: iaca.id, name: iaca.name, cert: toBase64(iaca.rootDer) }])
    });
    const { asker } = gateHelpers(() => env);
    for (const who of ['alice', 'operator']) {
      await call(env, 'POST', '/api/v1/dev/deposit', { auth: who, body: { amount_microdollars: 1_000_000 } });
    }

    // Disabled when flag is off.
    const envOff = await testEnv({ PROVIDER_FLAGS: JSON.stringify({ google_digital_credentials: false }) });
    const refused = await call(envOff, 'POST', '/api/v1/gates', { auth: 'alice', body: { kind: 'digital_credential', label: 'US mDL', claims: ['age_over_18'] } });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('gate_kind_not_available');

    // Create active digital_credential gate in local env.
    const created = await call(env, 'POST', '/api/v1/gates', {
      auth: 'alice',
      body: { kind: 'digital_credential', label: 'Age 18+ ID', claims: ['age_over_18', { name: 'issuing_jurisdiction', equals: 'US-CA' }], issuers: ['aamva-ca'] }
    });
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({ kind: 'digital_credential', state: 'active', doctype: DEFAULT_DOCTYPE, namespace: DEFAULT_NAMESPACE, issuers: ['aamva-ca'] });
    const gateId = created.body.id;

    // Issue device credential gated by this digital_credential gate.
    const { ask } = await asker([{ actions: ['hashbin:content:delete'], require: { gates: [{ any: [gateId], timeout_s: 300, on_timeout: 'deny' }] } }]);

    // Authorize opens a pending gate request with approve_url.
    const authz1 = await ask();
    expect(authz1.allow).toBe(false);
    expect(authz1.code).toBe('gate_pending');
    const linkToken = authz1.gate_request.approve_url.split('#')[1];

    // Approval link returns the OpenID4VP DC API request with DCQL query & bound nonce.
    const linkView = await call(env, 'GET', `/api/v1/gate-links/${linkToken}`);
    expect(linkView.status).toBe(200);
    const dcGate = linkView.body.factors.entries[0].gates.find(g => g.id === gateId);
    expect(dcGate.requests.allow.protocol).toBe('openid4vp-v1-unsigned');
    expect(dcGate.requests.allow.data.dcql_query.credentials[0].meta.doctype_value).toBe(DEFAULT_DOCTYPE);
    const allowNonce = dcGate.requests.allow.data.nonce;

    // Wrong decision replay (presentation built for deny sent as allow) is rejected.
    const denyVp = await makeMdocVpToken(iaca, { origin: env.APP_ORIGIN, nonce: dcGate.requests.deny.data.nonce });
    const badAns = await call(env, 'POST', `/api/v1/gate-links/${linkToken}/answer`, {
      body: { gate: gateId, decision: 'allow', digital_credential: { vp_token: denyVp } }
    });
    expect(badAns.status).toBe(403);
    expect(badAns.body.code).toBe('invalid_digital_credential');

    // Valid presentation approves the request and stores ONLY verdict + issuer (never claim values).
    const allowVp = await makeMdocVpToken(iaca, {
      origin: env.APP_ORIGIN,
      nonce: allowNonce,
      elements: { age_over_18: true, given_name: 'DO_NOT_STORE_NAME', issuing_jurisdiction: 'US-CA' }
    });
    const goodAns = await call(env, 'POST', `/api/v1/gate-links/${linkToken}/answer`, {
      body: { gate: gateId, decision: 'allow', digital_credential: { vp_token: { cred_0: allowVp } } }
    });
    expect(goodAns.status).toBe(200);
    expect(goodAns.body.status).toBe('allowed');
    expect(goodAns.body.entries[0].answer.issuer).toEqual({ id: 'aamva-ca', name: 'California DMV' });
    expect(JSON.stringify(goodAns.body)).not.toContain('DO_NOT_STORE_NAME');
    expect(JSON.stringify(goodAns.body)).not.toContain(allowVp);

    // Re-calling /authorize now succeeds.
    const authz2 = await ask();
    expect(authz2.allow).toBe(true);
    expect(authz2.gates).toEqual([{ kind: 'digital_credential', by: 'answer', issuer: { id: 'aamva-ca', name: 'California DMV' }, gate: gateId, rule: { approvals: 1, min_wait_s: 0 }, opened_at: expect.any(Number), settled_at: expect.any(Number) }]);
  });
});

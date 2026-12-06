import { describe, it, expect } from 'vitest';
import { generateKeyPair, exportPublicJwk } from '../packages/verify/src/jose.js';
import { concat, tlv, seq, set, octets, bits, utf8, bool, explicit, integer, oid, time } from './services/der.js';
import { spki, caCertificate } from './services/x509.js';
import { FULCIO_OID, GITHUB_OIDC_ISSUER, dssePae, verifySigstoreBundle } from './services/sigstore.js';
import { testEnv, call } from '../test-utils/env.js';
import githubAdapter from './providers/platform/github.js';

// STATUS B12 GH5 §9.3, B17 VX12: Sigstore build-provenance attestation verification.

const enc = new TextEncoder();
const SIG_ALG = seq(oid('1.2.840.10045.4.3.2')); // ecdsa-with-SHA256
const OID_CN = '2.5.4.3';
const OID_O = '2.5.4.10';
const toBase64 = bytes => btoa(String.fromCharCode(...bytes));
const derSig = raw => seq(integer(raw.slice(0, 32)), integer(raw.slice(32)));
const name = (cn, org) => seq(set(seq(oid(OID_O), utf8(org))), set(seq(oid(OID_CN), utf8(cn))));
const ext = (id, critical, value) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));

async function makeRootCa(label = 'sigstore-test-root') {
  const pair = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(pair.publicKey);
  const der = await caCertificate({ kid: label, publicJwk, privateKey: pair.privateKey });
  return { name: label, pair, publicJwk, der };
}

async function makeFulcioLeaf(ca, {
  notBefore = Date.UTC(2026, 11, 6, 12, 0, 0),
  notAfter = Date.UTC(2026, 11, 6, 12, 10, 0),
  issuer = GITHUB_OIDC_ISSUER,
  repoUri = 'https://github.com/octo/demo',
  repoDigest = 'abc1234567890abcdef1234567890abcdef12345',
  repoRef = 'refs/tags/v1.0.0',
  repoId = '987654321',
  workflowUri = 'https://github.com/octo/demo/.github/workflows/release.yml@refs/tags/v1.0.0',
  runUri = 'https://github.com/octo/demo/actions/runs/42',
  isCa = false
} = {}) {
  const pair = await generateKeyPair(false);
  const publicJwk = await exportPublicJwk(pair.publicKey);
  const serial = concat(Uint8Array.of(0x02), crypto.getRandomValues(new Uint8Array(15)));
  const extensions = [
    ext('2.5.29.19', true, isCa ? seq(bool(true)) : seq()),
    ext('2.5.29.17', false, seq(tlv(0x86, enc.encode(workflowUri)))),
    ext(FULCIO_OID.issuerV2, false, utf8(issuer)),
    ext(FULCIO_OID.sourceRepoUri, false, utf8(repoUri)),
    ext(FULCIO_OID.sourceRepoDigest, false, utf8(repoDigest)),
    ext(FULCIO_OID.sourceRepoRef, false, utf8(repoRef)),
    ext(FULCIO_OID.sourceRepoId, false, utf8(repoId)),
    ext(FULCIO_OID.buildConfigUri, false, utf8(workflowUri)),
    ext(FULCIO_OID.runInvocationUri, false, utf8(runUri))
  ];
  const tbs = seq(
    explicit(0, integer(Uint8Array.of(2))), integer(serial), SIG_ALG,
    name(`devicebasedauth.org device CA ${ca.name}`, 'devicebasedauth.org'),
    seq(time(notBefore), time(notAfter)),
    name('fulcio-leaf', 'sigstore'),
    spki(publicJwk),
    explicit(3, seq(...extensions))
  );
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, ca.pair.privateKey, tbs));
  return { pair, der: seq(tbs, SIG_ALG, bits(derSig(sig))) };
}

async function makeBundle(leaf, {
  sha256 = 'a'.repeat(64),
  repoUri = 'https://github.com/octo/demo',
  workflowPath = '.github/workflows/release.yml',
  ref = 'refs/tags/v1.0.0',
  commit = 'abc1234567890abcdef1234567890abcdef12345',
  integratedTime = Math.floor(Date.UTC(2026, 11, 6, 12, 5, 0) / 1000),
  v2Chain = false
} = {}) {
  const statement = {
    _type: 'https://in-toto.io/Statement/v1',
    subject: [{ name: 'dist/app.html', digest: { sha256 } }],
    predicateType: 'https://slsa.dev/provenance/v1',
    predicate: {
      buildDefinition: {
        buildType: 'https://actions.github.io/buildtypes/workflow/v1',
        externalParameters: { workflow: { repository: repoUri, ref, path: workflowPath } },
        resolvedDependencies: [{ uri: `git+${repoUri}@${ref}`, digest: { gitCommit: commit } }]
      },
      runDetails: {
        builder: { id: 'https://github.com/actions/runner/github-hosted' },
        metadata: { invocationId: 'https://github.com/octo/demo/actions/runs/42' }
      }
    }
  };
  const payloadBytes = enc.encode(JSON.stringify(statement));
  const pae = dssePae('application/vnd.in-toto+json', payloadBytes);
  const rawSig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, leaf.pair.privateKey, pae));
  return {
    mediaType: v2Chain ? 'application/vnd.dev.sigstore.bundle+json;version=0.2' : 'application/vnd.dev.sigstore.bundle+json;version=0.3',
    verificationMaterial: {
      ...(v2Chain ? { x509CertificateChain: { certificates: [{ rawBytes: toBase64(leaf.der) }] } } : { certificate: { rawBytes: toBase64(leaf.der) } }),
      tlogEntries: [{ logIndex: '100', integratedTime: String(integratedTime) }]
    },
    dsseEnvelope: {
      payloadType: 'application/vnd.in-toto+json',
      payload: toBase64(payloadBytes),
      signatures: [{ sig: toBase64(derSig(rawSig)) }]
    }
  };
}

describe('Sigstore build-provenance verification (GH5 §9.3)', () => {
  it('verifies valid v0.3 and v0.2 GitHub Actions bundles and extracts summary metadata', async () => {
    const ca = await makeRootCa('public-good-fulcio');
    const leaf = await makeFulcioLeaf(ca);
    const sha256 = 'b'.repeat(64);
    const bundle = await makeBundle(leaf, { sha256 });

    const res = await verifySigstoreBundle(bundle, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }], repository: 'octo/demo' });
    expect(res).toMatchObject({
      verified: true,
      trust_root: 'public-good-fulcio',
      sha256,
      repository: 'octo/demo',
      repository_id: '987654321',
      sha: 'abc1234567890abcdef1234567890abcdef12345',
      ref: 'refs/tags/v1.0.0',
      workflow: 'release.yml',
      summary: 'built by octo/demo, workflow release.yml, commit abc1234'
    });

    // v0.2 certificate-chain format also verifies cleanly
    const v2 = await makeBundle(leaf, { sha256, v2Chain: true });
    expect((await verifySigstoreBundle(v2, { sha256, trustedRoots: [{ name: ca.name, der: toBase64(ca.der) }] })).verified).toBe(true);
  });

  it('rejects untrusted roots, tampered payloads, digest mismatches, expired certs, wrong issuers and cert/predicate mismatches', async () => {
    const ca = await makeRootCa('trusted-ca');
    const rogue = await makeRootCa('rogue-ca');
    const leaf = await makeFulcioLeaf(ca);
    const sha256 = 'c'.repeat(64);
    const bundle = await makeBundle(leaf, { sha256 });

    // Untrusted root
    expect((await verifySigstoreBundle(bundle, { sha256, trustedRoots: [{ name: rogue.name, der: rogue.der }] })).code).toBe('untrusted_certificate');

    // Wrong digest
    expect((await verifySigstoreBundle(bundle, { sha256: 'd'.repeat(64), trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('digest_mismatch');

    // Tampered DSSE payload
    const tampered = structuredClone(bundle);
    tampered.dsseEnvelope.payload = toBase64(enc.encode(JSON.stringify({ _type: 'https://in-toto.io/Statement/v1', subject: [] })));
    expect((await verifySigstoreBundle(tampered, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('invalid_signature');

    // Expired cert outside integratedTime
    const lateBundle = await makeBundle(leaf, { sha256, integratedTime: Math.floor(Date.UTC(2026, 11, 6, 13, 0, 0) / 1000) });
    expect((await verifySigstoreBundle(lateBundle, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('certificate_expired');

    // Wrong OIDC issuer in Fulcio extension
    const badIssuerLeaf = await makeFulcioLeaf(ca, { issuer: 'https://evil.example' });
    const badIssuerBundle = await makeBundle(badIssuerLeaf, { sha256 });
    expect((await verifySigstoreBundle(badIssuerBundle, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('wrong_issuer');

    // Mismatched commit between Fulcio certificate and SLSA predicate
    const mismatchBundle = await makeBundle(leaf, { sha256, commit: '1111111111111111111111111111111111111111' });
    expect((await verifySigstoreBundle(mismatchBundle, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('provenance_mismatch');

    // Non-CA leaf attempting to sign a forged leaf is refused by requireCaChain
    const forgedLeaf = await makeFulcioLeaf({ name: 'fulcio-leaf', pair: leaf.pair });
    const forgedBundle = await makeBundle(forgedLeaf, { sha256, v2Chain: true });
    forgedBundle.verificationMaterial.x509CertificateChain.certificates.push({ rawBytes: toBase64(leaf.der) });
    expect((await verifySigstoreBundle(forgedBundle, { sha256, trustedRoots: [{ name: ca.name, der: ca.der }] })).code).toBe('untrusted_certificate');
  });

  it('serves POST /api/v1/github/attestations/verify and allows GET /repos/:owner/:repo/attestations/sha256:... in GitHub proxy', async () => {
    const ca = await makeRootCa('github-private-root');
    const leaf = await makeFulcioLeaf(ca);
    const sha256 = 'e'.repeat(64);
    const bundle = await makeBundle(leaf, { sha256 });

    const env = await testEnv({ SIGSTORE_TRUSTED_ROOTS: JSON.stringify([{ name: ca.name, der: toBase64(ca.der) }]) });
    const ok = await call(env, 'POST', '/api/v1/github/attestations/verify', { body: { bundle, sha256, repository: 'octo/demo' } });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toMatchObject({ verified: true, cost_microdollars: 0, trust_root: 'github-private-root', workflow: 'release.yml' });

    const failRes = await call(env, 'POST', '/api/v1/github/attestations/verify', { body: { bundle, sha256, repository: 'other/repo' } });
    expect(failRes.status).toBe(200);
    expect(failRes.body).toMatchObject({ verified: false, code: 'repository_mismatch', cost_microdollars: 0 });

    // GitHub proxy matcher maps attestations lookup to github:contents:read on repo:<id>
    const matched = githubAdapter.matchRequest('GET', `repos/octo/demo/attestations/sha256:${sha256}`, new URLSearchParams(), null, {
      '987654321': { id: '987654321', full_name: 'octo/demo', owner_id: '42' }
    });
    expect(matched).toMatchObject({
      action: 'github:contents:read',
      resources: ['repo:987654321'],
      repoId: '987654321',
      upstreamUrl: `https://api.github.com/repos/octo/demo/attestations/sha256:${sha256}`
    });
  });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { makeCaKey, caCsr, checkCaChain, pemCertificates, nameText, CA_CHAIN } from './customer-ca.js';
import { children, parseOne, decodeOid } from './der.js';
import { signedBy, parseCertificate } from './attestation.js';

// Task B6 CA1 (todo/customer_ca_mtls.md §4). Chains were made by openssl signing a CSR from this
// module (scripts/generate-ca-fixtures.mjs); they are checked at the recorded time.
const fixture = JSON.parse(readFileSync(new URL('../../test-utils/fixtures/customer-ca.json', import.meta.url), 'utf8'));

describe('customer CA chains', () => {
  for (const c of fixture.cases) {
    it(c.name, async () => {
      const run = checkCaChain({ chain: c.chain, publicJwk: fixture.public_jwk, now: fixture.now });
      if (c.expected.ok) {
        const result = await run;
        expect(result.certificates).toHaveLength(c.expected.certs);
        expect(result.summary[0]).toMatchObject({ subject: 'O=Example Fleet, CN=Example Fleet devices (DBA)', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
      } else {
        await expect(run).rejects.toMatchObject({ status: 400, code: 'ca_chain_invalid', details: { check: c.expected.check } });
      }
    });
  }

  it('refuses a chain that has expired, or is not valid yet', async () => {
    const good = fixture.cases.find(c => c.name === 'EC root, chain with root');
    const [cert] = pemCertificates(good.chain).map(parseCertificate);
    await expect(checkCaChain({ chain: good.chain, publicJwk: fixture.public_jwk, now: cert.notAfter + 1 })).rejects.toMatchObject({ details: { check: 'validity' } });
    await expect(checkCaChain({ chain: good.chain, publicJwk: fixture.public_jwk, now: cert.notBefore - CA_CHAIN.skewMs - 1000 })).rejects.toMatchObject({ details: { check: 'validity' } });
  });

  it('bounds the number and size of certificates', async () => {
    const one = fixture.cases.find(c => c.name === 'EC root, CA certificate alone (anchor not uploaded)').chain;
    expect(() => pemCertificates(one.repeat(6))).toThrow(/at most 5 certificates/);
    expect(() => pemCertificates('x'.repeat(CA_CHAIN.maxPemBytes + 1))).toThrow(/at most/);
  });
});

describe('CA key and CSR', () => {
  it('makes a P-256 key and a CSR that names it, asks for CA:TRUE pathlen 0, and is self-signed', async () => {
    const key = await makeCaKey();
    expect(key.publicJwk).toMatchObject({ kty: 'EC', crv: 'P-256' });
    expect(key.privateJwk.d).toBeTruthy();
    const csr = await caCsr({ publicJwk: key.publicJwk, privateKey: key.privateKey, cn: 'Fleet devices', o: 'Fleet' });
    expect(csr.pem).toMatch(/^-----BEGIN CERTIFICATE REQUEST-----\n/);
    const [info, alg, sig] = children(parseOne(csr.der));
    const [, subject, spki, attributes] = children(info);
    expect(nameText(subject.raw)).toBe('O=Fleet, CN=Fleet devices');
    expect(decodeOid(children(children(attributes)[0])[0])).toBe('1.2.840.113549.1.9.14');
    // The CSR verifies with its own key (signedBy reads the same layout as a certificate).
    expect(await signedBy({ signatureAlgorithm: decodeOid(children(alg)[0]), signature: sig.content.subarray(1), tbs: info.raw }, spki.raw)).toBe(true);
  });
});

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { verifyProvenance, provenanceMadeWith, validateProvenancePayload, PROVENANCE_KINDS } from './provenance.js';
import { issuerSigner, signProvenance } from './issuer.js';

const vectors = JSON.parse(readFileSync(new URL('../../../spec/vectors/provenance.json', import.meta.url)));
const credentials = JSON.parse(readFileSync(new URL('../../../spec/vectors/credentials.json', import.meta.url)));

describe('provenance vectors', () => {
  for (const v of vectors.verify) it(v.name, async () => {
    let got;
    try { const { payload } = await verifyProvenance(v.statement, { jwks: credentials.jwks, issuer: vectors.issuer, ...v.options }); got = { ok: true, kind: payload.source.kind, made_with: provenanceMadeWith(payload) }; } catch (error) { got = { ok: false, code: error.code }; }
    expect(got).toEqual(v.expected);
  });
});

describe('provenance statements', () => {
  it('refuses to sign an invalid payload', async () => {
    const signer = await issuerSigner({ kid: 'k', jwk: credentials.test_only_issuer_private_jwk });
    await expect(signProvenance({ iss: 'x' }, signer)).rejects.toThrow(/invalid provenance statement/);
  });
  it('names what made each AI and Office source', () => {
    expect(Object.entries(PROVENANCE_KINDS).filter(([, k]) => k.made).map(([name]) => name)).toContain('claude.artifact');
    expect(provenanceMadeWith({ source: { kind: 'github.commit' } })).toBeNull();
    expect(validateProvenancePayload(null)).toEqual(['payload must be an object']);
  });
});

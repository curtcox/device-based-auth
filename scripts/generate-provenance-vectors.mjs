// Writes spec/vectors/provenance.json (STATUS B17 VX12/VX14), signed with the TEST-ONLY issuer key
// of spec/vectors/credentials.json. ES256 signatures differ on every run, so the file is frozen
// once written: pass --resign to rewrite it. Run: node scripts/generate-provenance-vectors.mjs
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { issuerSigner, signProvenance, signJws, b64u, verifyProvenance, provenanceMadeWith, PROVENANCE_TYP } from '../packages/verify/src/index.js';

const FILE = 'spec/vectors/provenance.json';
if (existsSync(FILE) && !process.argv.includes('--resign')) { console.log(`${FILE} exists; pass --resign to regenerate signatures`); process.exit(0); }
const credentials = JSON.parse(readFileSync('spec/vectors/credentials.json', 'utf8'));
const signer = await issuerSigner({ kid: credentials.jwks.keys[0].kid, jwk: credentials.test_only_issuer_private_jwk });
const ISSUER = credentials.issuer; const NOW = 1798500000;
const SHA = 'b5bb9d8014a0f9b1d61e21e796d78dccdf1352f23cd32812f4850b878ae4944c';
const base = { iss: ISSUER, aud: 'hashbin.org', sub: 'sub_VECTORS0001', jti: 'prv_VECTORS000000001', iat: NOW, content: { sha256: SHA, size: 4, media_type: 'text/plain' } };
const raw = payload => signJws({ typ: PROVENANCE_TYP, kid: signer.kid }, payload, signer.key);
const at = (source, over = {}) => ({ ...base, source, ...over });

const cases = [];
const add = (name, statement, options = {}) => cases.push({ name, statement, options });
const commit = { kind: 'github.commit', asserted_by: 'proxy', repository: 'alice/site', repository_id: '123456', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', path: 'dist/index.html' };
const good = await signProvenance(at(commit), signer);
add('GitHub commit fetched by DBA\'s proxy', good, { audience: 'hashbin.org', sha256: SHA });
add('GitHub Actions run, from a workload credential', await signProvenance(at({ kind: 'github.actions', asserted_by: 'workload', repository: 'alice/site', repository_id: '123456', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3', ref: 'refs/heads/main', workflow_ref: 'alice/site/.github/workflows/publish.yml@refs/heads/main', run_id: '9876543210' }), signer));
add('Claude artifact, as the publisher says', await signProvenance(at({ kind: 'claude.artifact', asserted_by: 'publisher', url: 'https://claude.ai/public/artifacts/0b1c2d3e', version_id: 'v3' }, { jti: 'prv_VECTORS000000002' }), signer));
add('upload with only a hash', await signProvenance({ ...at({ kind: 'upload', asserted_by: 'publisher' }), content: { sha256: SHA } }, signer));
add('OneDrive file at a version', await signProvenance(at({ kind: 'microsoft.word', asserted_by: 'proxy', drive_id: 'b!drive', item_id: '01ITEM', version: '"{ETAG},3"' }), signer));
add('Excel worksheet exported as CSV', await signProvenance(at({ kind: 'microsoft.excel', asserted_by: 'proxy', drive_id: 'b!drive', item_id: '01BOOK', version: '"{ETAG},7"', worksheet: 'Open incidents' }), signer));
add('Google Docs revision', await signProvenance(at({ kind: 'google.docs', asserted_by: 'proxy', file_id: '1AbCdEf', revision: '42' }), signer));
add('ChatGPT site without a URL', await signProvenance(at({ kind: 'chatgpt.site', asserted_by: 'publisher' }), signer));
add('not a JWS', 'not.a.jws!');
{ const [h, , sig] = good.split('.'); add('tampered payload', `${h}.${b64u(JSON.stringify(at({ ...commit, repository: 'mallory/site' })))}.${sig}`); }
add('another typ', await signJws({ typ: 'dba-device+jwt', kid: signer.kid }, at(commit), signer.key));
add('unknown kid', await signJws({ typ: PROVENANCE_TYP, kid: 'nobody' }, at(commit), signer.key));
add('another issuer', await raw(at(commit, { iss: 'https://example.com' })));
add('unknown source kind', await raw(at({ kind: 'dropbox.file', asserted_by: 'publisher' })));
add('missing required source member', await raw(at({ kind: 'github.commit', asserted_by: 'proxy', repository: 'alice/site', sha: 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3' })));
add('source member not allowed for the kind', await raw(at({ ...commit, run_id: '1' })));
add('worksheet on a Word file', await raw(at({ kind: 'microsoft.word', asserted_by: 'proxy', drive_id: 'b!drive', item_id: '01ITEM', version: '"{ETAG},3"', worksheet: 'Sheet1' })));
add('asserted_by missing', await raw(at({ kind: 'upload' })));
add('URL not https', await raw(at({ kind: 'codex', asserted_by: 'publisher', url: 'http://chatgpt.com/codex' })));
add('hash in upper case', await raw({ ...at(commit), content: { sha256: SHA.toUpperCase() } }));
add('negative size', await raw({ ...at(commit), content: { sha256: SHA, size: -1 } }));
add('bad media type', await raw({ ...at(commit), content: { sha256: SHA, media_type: 'text' } }));
add('extra claim', await raw(at(commit, { exp: NOW + 1 })));
add('bad jti', await raw(at(commit, { jti: 'crd_1' })));
add('empty source member', await raw(at({ ...commit, path: '' })));
add('for another site', good, { audience: 'cronly.org' });
add('for other content', good, { sha256: '0'.repeat(64) });

const verify = [];
for (const c of cases) {
  let expected;
  try { const { payload } = await verifyProvenance(c.statement, { jwks: credentials.jwks, ...c.options }); expected = { ok: true, kind: payload.source.kind, made_with: provenanceMadeWith(payload) }; } catch (error) { expected = { ok: false, code: error.code }; }
  verify.push({ ...c, expected });
}
writeFileSync(FILE, `${JSON.stringify({
  description: 'Provenance statement vectors (spec/provenance.md; STATUS B17, VX12/VX14). Verify each statement with the issuer and JWKS of spec/vectors/credentials.json (its TEST-ONLY issuer key signed them) and the options given (audience, sha256).',
  issuer: ISSUER,
  verify
}, null, 2)}\n`);
console.log(verify.map(v => `${(v.expected.ok ? 'ok ' + v.expected.kind : v.expected.code).padEnd(24)} ${v.name}`).join('\n'));

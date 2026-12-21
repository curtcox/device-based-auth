/**
 * Sigstore build-provenance attestation verifier (task B12 GH5 §9.3, B17 VX12;
 * todo/github_integration.md §9.3): verifies `actions/attest-build-provenance` Sigstore bundles
 * (v0.2 / v0.3) against a content SHA-256 and trusted Fulcio CA roots (public-good Sigstore for
 * public repositories, GitHub's root for private repositories).
 *
 * Pure WebCrypto + DER/X.509 (reusing src/services/attestation.js and der.js), zero dependencies.
 * Failures are returned explicitly (never hidden) so hashbin can store and display the outcome.
 */
import { assert, readJson } from '../utils/errors.js';
import { children, parseOne, expectTag, decodeOid } from './der.js';
import { parseCertificate, signedBy, requireCaChain } from './attestation.js';

export const GITHUB_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
const SHA256_RE = /^[0-9a-f]{64}$/;
const IN_TOTO_TYPE = 'https://in-toto.io/Statement/v1';
const SLSA_V1 = 'https://slsa.dev/provenance/v1';
const DSSE_PAYLOAD_TYPE = 'application/vnd.in-toto+json';
const ALLOWED_MEDIA_TYPES = new Set([
  'application/vnd.dev.sigstore.bundle+json;version=0.2',
  'application/vnd.dev.sigstore.bundle+json;version=0.3',
  'application/vnd.dev.sigstore.bundle.v0.3+json'
]);

/** Fulcio X.509 certificate extension OIDs (Sigstore Fulcio OID specification). */
export const FULCIO_OID = Object.freeze({
  issuerV1: '1.3.6.1.4.1.57264.1.1',
  issuerV2: '1.3.6.1.4.1.57264.1.8',
  sourceRepoUri: '1.3.6.1.4.1.57264.1.12',
  sourceRepoDigest: '1.3.6.1.4.1.57264.1.13',
  sourceRepoRef: '1.3.6.1.4.1.57264.1.14',
  sourceRepoId: '1.3.6.1.4.1.57264.1.15',
  buildConfigUri: '1.3.6.1.4.1.57264.1.18',
  runInvocationUri: '1.3.6.1.4.1.57264.1.21'
});

const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32, 'SHA-256'], '1.3.132.0.34': ['P-384', 48, 'SHA-384'] };
const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

function fromBase64(b64) {
  if (typeof b64 !== 'string' || !b64) throw new Error('expected base64 string');
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** DSSE Pre-Authentication Encoding (PAE): `DSSEv1 <len(type)> <type> <len(body)> <body>`. */
export function dssePae(payloadType, payloadBytes) {
  const typeBytes = enc.encode(payloadType);
  return concatBytes(enc.encode(`DSSEv1 ${typeBytes.length} `), typeBytes, enc.encode(` ${payloadBytes.length} `), payloadBytes);
}

/** DER Ecdsa-Sig-Value to fixed-width r ‖ s for WebCrypto ECDSA.verify. */
function derToRawEcdsa(der, size) {
  const [r, s] = children(parseOne(der)).map(e => expectTag(e, 2, 'INTEGER').content);
  const out = new Uint8Array(size * 2);
  for (const [value, offset] of [[r, 0], [s, size]]) {
    const trimmed = value.subarray(Math.max(0, value.length - size));
    if (value.length > size && value.subarray(0, value.length - size).some(b => b !== 0)) throw new Error('ECDSA integer too large');
    out.set(trimmed, offset + size - trimmed.length);
  }
  return out;
}

/** Verify a DSSE signature against a certificate's SubjectPublicKeyInfo (ECDSA P-256/P-384 or RSA-SHA256). */
async function verifyDsseSignature(spki, pae, sigBytes) {
  const [alg] = children(parseOne(spki));
  const [keyOid, params] = children(alg);
  const keyType = decodeOid(keyOid);
  if (keyType === '1.2.840.10045.2.1') {
    const curve = CURVES[decodeOid(params)];
    if (!curve) throw new Error('unsupported EC curve in signing certificate');
    const key = await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve[0] }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: curve[2] }, key, derToRawEcdsa(sigBytes, curve[1]), pae);
  }
  if (keyType === '1.2.840.113549.1.1.1') {
    const key = await crypto.subtle.importKey('spki', spki, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, pae);
  }
  throw new Error(`unsupported signing key OID ${keyType}`);
}

/** Decode a Fulcio extension value: V2 extensions wrap a DER UTF8String; V1 stores raw UTF-8. */
function decodeFulcioString(bytes, isV2 = true) {
  if (!bytes) return null;
  if (isV2) {
    try {
      const node = parseOne(bytes);
      if (node.cls === 0 && (node.tag === 12 || node.tag === 22)) return dec.decode(node.content);
    } catch { /* fall through to raw UTF-8 */ }
  }
  try { return dec.decode(bytes); } catch { return null; }
}

/** Extract SubjectAltName URIs (GeneralName [6] uniformResourceIdentifier) from a parsed cert. */
function sanUris(cert) {
  const raw = cert.extensions.get('2.5.29.17');
  if (!raw) return [];
  const uris = [];
  for (const gn of children(expectTag(parseOne(raw), 16, 'SubjectAltName'))) {
    if (gn.cls === 2 && gn.tag === 6) uris.push(dec.decode(gn.content));
  }
  return uris;
}

/** Extract Fulcio GitHub Actions claims from the leaf certificate. */
function extractFulcioClaims(leaf) {
  const get = (oid, v2 = true) => decodeFulcioString(leaf.extensions.get(oid), v2);
  return {
    issuer: get(FULCIO_OID.issuerV2, true) || get(FULCIO_OID.issuerV1, false),
    source_repo_uri: get(FULCIO_OID.sourceRepoUri, true),
    source_repo_digest: get(FULCIO_OID.sourceRepoDigest, true),
    source_repo_ref: get(FULCIO_OID.sourceRepoRef, true),
    source_repo_id: get(FULCIO_OID.sourceRepoId, true),
    build_config_uri: get(FULCIO_OID.buildConfigUri, true),
    run_invocation_uri: get(FULCIO_OID.runInvocationUri, true),
    san_uris: sanUris(leaf)
  };
}

/** Parse owner/repo from a GitHub repository URL (`https://github.com/owner/repo`). */
function repoFromUri(uri) {
  if (typeof uri !== 'string') return null;
  try {
    const u = new URL(uri);
    if (u.protocol !== 'https:') return null;
    const parts = u.pathname.replace(/^\/+/, '').split('/');
    return parts.length >= 2 && parts[0] && parts[1] ? `${parts[0]}/${parts[1]}` : null;
  } catch { return null; }
}

/** Extract a short workflow filename (e.g. `release.yml`) from a workflow path or URI. */
function shortWorkflow(pathOrUri) {
  if (typeof pathOrUri !== 'string' || !pathOrUri) return null;
  const beforeRef = pathOrUri.split('@')[0];
  return beforeRef.split('/').pop() || null;
}

function parseTrustedRoots(roots) {
  if (!Array.isArray(roots) || !roots.length) throw new Error('at least one trusted Sigstore root certificate is required');
  return roots.map((r, i) => {
    const name = typeof r?.name === 'string' && r.name ? r.name : `root-${i}`;
    const bytes = r?.der instanceof Uint8Array ? r.der : typeof r?.der === 'string' ? fromBase64(r.der) : r instanceof Uint8Array ? r : typeof r === 'string' ? fromBase64(r) : null;
    if (!bytes) throw new Error(`trusted root ${name} has no DER bytes`);
    return { name, cert: parseCertificate(bytes) };
  });
}

function extractBundleCerts(bundle) {
  const vm = bundle?.verificationMaterial;
  if (!vm || typeof vm !== 'object') throw new Error('bundle missing verificationMaterial');
  if (vm.certificate?.rawBytes) return [parseCertificate(fromBase64(vm.certificate.rawBytes))];
  const list = vm.x509CertificateChain?.certificates;
  if (Array.isArray(list) && list.length) return list.map(c => parseCertificate(fromBase64(c.rawBytes)));
  throw new Error('bundle has no X.509 signing certificate');
}

function bundleTimestampMs(bundle, now) {
  const entry = bundle?.verificationMaterial?.tlogEntries?.[0];
  if (entry?.integratedTime !== undefined) {
    const secs = Number(entry.integratedTime);
    if (Number.isFinite(secs) && secs > 0) return secs * 1000;
  }
  return now;
}

/** Why a bundle does not verify: `code` for the caller to store, the message for people. */
class BundleRefusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}
const refuse = (code, message) => { throw new BundleRefusal(code, message); };
/** What `read` returns, or a refusal with `code` when it throws. */
const orRefuse = (code, read, prefix = '') => { try { return read(); } catch (error) { return refuse(code, `${prefix}${error.message}`); } };

async function eachSignedByNext(chain) {
  for (let i = 0; i < chain.length - 1; i++) if (!await signedBy(chain[i], chain[i + 1].spki)) return false;
  return true;
}

/** The pinned Fulcio / GitHub trust root the certificate chain ends at. */
async function trustedRootOf(certs, roots) {
  for (const root of roots) {
    const chain = [...certs, root.cert];
    try {
      requireCaChain(chain);
      if (await eachSignedByNext(chain)) return root;
    } catch { /* try next root */ }
  }
  return refuse('untrusted_certificate', 'Signing certificate does not chain to any trusted Sigstore root');
}

/** The DSSE envelope's payload, once the leaf certificate's key is known to have signed it. */
async function signedPayload(dsse, leaf) {
  if (!dsse || dsse.payloadType !== DSSE_PAYLOAD_TYPE || typeof dsse.payload !== 'string' || !Array.isArray(dsse.signatures) || !dsse.signatures.length) {
    refuse('invalid_dsse', 'Bundle missing valid in-toto DSSE envelope');
  }
  const [payload, signature] = orRefuse('invalid_dsse', () => [fromBase64(dsse.payload), fromBase64(dsse.signatures[0].sig)], 'Unreadable DSSE encoding: ');
  let valid = false;
  try { valid = await verifyDsseSignature(leaf.spki, dssePae(dsse.payloadType, payload), signature); }
  catch (err) { refuse('invalid_signature', err.message); }
  if (!valid) refuse('invalid_signature', 'DSSE signature does not verify against the signing certificate');
  return payload;
}

/** The in-toto v1 / SLSA Provenance v1 statement in a payload, which must name the content. */
function provenanceStatement(payload, sha256) {
  let statement;
  try { statement = JSON.parse(dec.decode(payload)); } catch { refuse('invalid_statement', 'DSSE payload is not valid JSON'); }
  if (statement._type !== IN_TOTO_TYPE) refuse('invalid_statement', `Unsupported statement _type: ${statement._type}`);
  if (statement.predicateType !== SLSA_V1) refuse('invalid_statement', `Unsupported predicateType: ${statement.predicateType}`);
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  if (!subjects.some(s => s?.digest?.sha256 === sha256)) refuse('digest_mismatch', `Attestation subjects do not include sha256:${sha256}`);
  return statement;
}

/** The source repository, on which the certificate and the SLSA predicate must agree. */
function sourceRepository(fulcio, workflow, expected) {
  const certRepo = repoFromUri(fulcio.source_repo_uri);
  const predRepo = repoFromUri(workflow.repository);
  if (certRepo && predRepo && certRepo.toLowerCase() !== predRepo.toLowerCase()) {
    refuse('provenance_mismatch', `Certificate repository (${certRepo}) does not match SLSA predicate (${predRepo})`);
  }
  const repository = certRepo || predRepo;
  if (!repository) refuse('missing_repository', 'Attestation does not identify a source repository');
  if (expected && repository.toLowerCase() !== String(expected).toLowerCase()) {
    refuse('repository_mismatch', `Attestation is for ${repository}, expected ${expected}`);
  }
  return repository;
}

/** The source commit (null when unnamed), on which the two must agree as well. */
function sourceCommit(fulcio, build) {
  const deps = Array.isArray(build?.resolvedDependencies) ? build.resolvedDependencies : [];
  const predCommit = deps.find(d => typeof d?.digest?.gitCommit === 'string')?.digest?.gitCommit || null;
  if (fulcio.source_repo_digest && predCommit && fulcio.source_repo_digest !== predCommit) {
    refuse('provenance_mismatch', 'Certificate commit digest does not match SLSA predicate gitCommit');
  }
  return fulcio.source_repo_digest || predCommit;
}

/** Cross-check the certificate's Fulcio GitHub Actions identity with the SLSA provenance claims. */
function buildClaims(leaf, { predicate }, { repository: expected, expectedIssuer }) {
  const fulcio = extractFulcioClaims(leaf);
  if (fulcio.issuer !== expectedIssuer) {
    refuse('wrong_issuer', `Signing certificate OIDC issuer is ${fulcio.issuer || 'missing'}, expected ${expectedIssuer}`);
  }
  const build = predicate?.buildDefinition;
  const workflow = build?.externalParameters?.workflow || {};
  const repository = sourceRepository(fulcio, workflow, expected);
  const sha = sourceCommit(fulcio, build);
  const workflowRef = fulcio.build_config_uri || fulcio.san_uris[0] || workflow.path || null;
  return {
    repository,
    repository_id: fulcio.source_repo_id || null,
    sha,
    ref: fulcio.source_repo_ref || workflow.ref || null,
    workflow: shortWorkflow(workflow.path || workflowRef),
    workflow_ref: workflowRef,
    run_url: fulcio.run_invocation_uri || predicate?.runDetails?.metadata?.invocationId || null
  };
}

async function verifiedBuild(bundle, { sha256, trustedRoots, now, ...expected }) {
  if (!bundle || typeof bundle !== 'object') refuse('invalid_bundle', 'Sigstore bundle must be a JSON object');
  if (typeof sha256 !== 'string' || !SHA256_RE.test(sha256)) refuse('invalid_sha256', 'sha256 must be 64 lower-case hex digits');
  if (!ALLOWED_MEDIA_TYPES.has(bundle.mediaType)) refuse('unsupported_bundle', `Unsupported Sigstore bundle mediaType: ${bundle.mediaType || 'missing'}`);
  const roots = orRefuse('no_trust_root', () => parseTrustedRoots(trustedRoots));
  const certs = orRefuse('invalid_certificate', () => extractBundleCerts(bundle));
  const [leaf] = certs;
  const root = await trustedRootOf(certs, roots);

  const checkTime = bundleTimestampMs(bundle, now);
  if (checkTime < leaf.notBefore || checkTime > leaf.notAfter) refuse('certificate_expired', 'Signing certificate was not valid at the bundle timestamp');

  const statement = provenanceStatement(await signedPayload(bundle.dsseEnvelope, leaf), sha256);
  const claims = buildClaims(leaf, statement, expected);
  const { repository, workflow, sha } = claims;
  return {
    verified: true,
    trust_root: root.name,
    sha256,
    ...claims,
    integrated_time: new Date(checkTime).toISOString(),
    summary: `built by ${repository}${workflow ? `, workflow ${workflow}` : ''}${sha ? `, commit ${sha.slice(0, 7)}` : ''}`
  };
}

/**
 * Verify a Sigstore build-provenance bundle against a content SHA-256 and trusted Fulcio CA roots.
 * Returns `{ verified: true, ... }` or `{ verified: false, code, error }` (never hides failures).
 */
export async function verifySigstoreBundle(bundle, { sha256, trustedRoots, repository, expectedIssuer = GITHUB_OIDC_ISSUER, now = Date.now() } = {}) {
  try { return await verifiedBuild(bundle, { sha256, trustedRoots, repository, expectedIssuer, now }); } catch (error) {
    if (error instanceof BundleRefusal) return { verified: false, code: error.code, error: error.message };
    throw error;
  }
}

/** Configured Sigstore roots from env.SIGSTORE_TRUSTED_ROOTS (JSON [{ name, der }]). */
function configuredSigstoreRoots(env) {
  if (!env?.SIGSTORE_TRUSTED_ROOTS) return [];
  try {
    const parsed = JSON.parse(env.SIGSTORE_TRUSTED_ROOTS);
    return Array.isArray(parsed) ? parsed : [];
  } catch { return []; }
}

/**
 * POST /api/v1/github/attestations/verify (PUBLIC, free, GH5 §9.3): stateless verification of a
 * GitHub Artifact Attestation Sigstore bundle against a content sha256 and configured (or in
 * local mode, caller-supplied) trusted Fulcio roots. Failures return HTTP 200 with verified:false
 * so callers can store and display them honestly.
 */
export async function verifyGithubAttestation(request, env) {
  const body = await readJson(request, 256 * 1024);
  assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'The body must be a JSON object');
  const roots = configuredSigstoreRoots(env);
  const callerRoots = env.ENVIRONMENT === 'local' && Array.isArray(body.trusted_roots) ? body.trusted_roots : [];
  const trustedRoots = roots.length ? roots : callerRoots;
  assert(trustedRoots.length > 0, 'sigstore_not_configured', 'SIGSTORE_TRUSTED_ROOTS is not configured', 503);
  const result = await verifySigstoreBundle(body.bundle, {
    sha256: body.sha256,
    trustedRoots,
    repository: body.repository
  });
  return { ...result, cost_microdollars: 0 };
}

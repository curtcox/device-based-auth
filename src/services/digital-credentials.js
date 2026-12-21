/**
 * Digital credentials as a gate (task B7 / B16 GO11, todo/google_integration.md §15.2):
 * OpenID4VP over the browser Digital Credentials API (ISO 18013-5 mdoc). DBA asks the wallet for
 * only the claims configured on the gate, checks the issuer's COSE_Sign1 Mobile Security Object
 * against a pinned trust list (e.g. AAMVA IACA roots), checks holder DeviceAuthentication bound
 * to this gate request's origin and nonce, checks each IssuerSignedItem digest, and keeps ONLY
 * the verdict and matched issuer — never the document or any disclosed claim values.
 */
import { assert } from '../utils/errors.js';
import { b64u, unb64u } from '../../packages/verify/src/jose.js';
import { CborTag, decodeCbor, encodeCbor } from './cbor.js';
import { parseCertificate, requireCaChain, signedBy } from './attestation.js';
import { answerChallenge } from './webauthn.js';
import { children, parseOne, decodeOid } from './der.js';
import { flagEnabled } from '../providers/registry.js';
import { MINUTE } from '../utils/time.js';

export const DEFAULT_DOCTYPE = 'org.iso.18013.5.1.mDL';
export const DEFAULT_NAMESPACE = 'org.iso.18013.5.1';
const DOCTYPE_RE = /^[A-Za-z0-9._-]{3,128}$/;
const CLAIM_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const ISSUER_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const MAX_CLAIMS = 8;
const MAX_ISSUERS = 16;
const MAX_VP_BYTES = 65536;
const MAX_CHAIN = 8;
const SKEW_MS = 5 * MINUTE;

const COSE_ALGS = {
  [-7]: { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256', size: 32 },
  [-35]: { name: 'ECDSA', namedCurve: 'P-384', hash: 'SHA-384', size: 48 },
  [-36]: { name: 'ECDSA', namedCurve: 'P-521', hash: 'SHA-512', size: 66 }
};
const COSE_CURVES = { 1: ['P-256', 32], 2: ['P-384', 48], 3: ['P-521', 66] };
const SPKI_CURVES = { '1.2.840.10045.3.1.7': 'P-256', '1.3.132.0.34': 'P-384', '1.3.132.0.35': 'P-521' };
const DIGEST_ALGS = new Set(['SHA-256', 'SHA-384', 'SHA-512']);

/** A digital-credential presentation error (treated like a wrong factor answer). */
export class DigitalCredentialError extends Error {
  constructor(message) { super(message); this.code = 'invalid_digital_credential'; }
}
const fail = message => { throw new DigitalCredentialError(message); };
const equalBytes = (a, b) => a instanceof Uint8Array && b instanceof Uint8Array && a.length === b.length && a.every((v, i) => v === b[i]);
const sha = async (alg, bytes) => new Uint8Array(await crypto.subtle.digest(alg, bytes));
const spkiSha256 = async spki => btoa(String.fromCharCode(...await sha('SHA-256', spki)));

/** Digital-credential gates are behind the google_digital_credentials flag (default off in production until D35). */
const digitalCredentialGatesAvailable = env => flagEnabled(env, 'google_digital_credentials');

/**
 * Clean a request to create a `digital_credential` gate.
 * @param {object} body
 * @param {object} [env]
 */
export function cleanDigitalCredentialGate(body, env = {}) {
  assert(digitalCredentialGatesAvailable(env), 'gate_kind_not_available', 'Digital-credential gates are not enabled on this server yet', 400);
  const doctype = body.doctype === undefined ? DEFAULT_DOCTYPE : String(body.doctype);
  const namespace = body.namespace === undefined ? DEFAULT_NAMESPACE : String(body.namespace);
  assert(DOCTYPE_RE.test(doctype), 'invalid_gate', 'doctype must be a valid mdoc doctype (e.g. org.iso.18013.5.1.mDL)');
  assert(DOCTYPE_RE.test(namespace), 'invalid_gate', 'namespace must be a valid mdoc namespace (e.g. org.iso.18013.5.1)');
  assert(Array.isArray(body.claims) && body.claims.length >= 1 && body.claims.length <= MAX_CLAIMS, 'invalid_gate', `claims must list 1–${MAX_CLAIMS} requested claims`);
  const seen = new Set();
  const claims = body.claims.map((entry, i) => {
    const raw = typeof entry === 'string' ? { name: entry } : entry;
    assert(raw && typeof raw === 'object' && !Array.isArray(raw), 'invalid_gate', `claims[${i}] must be a claim name or { name, equals? }`);
    assert(typeof raw.name === 'string' && CLAIM_NAME_RE.test(raw.name), 'invalid_gate', `claims[${i}].name must be a lower_snake_case claim name`);
    assert(!seen.has(raw.name), 'invalid_gate', `claims[${i}].name (${raw.name}) is duplicated`);
    seen.add(raw.name);
    if (raw.equals === undefined) return { name: raw.name };
    const t = typeof raw.equals;
    assert(t === 'boolean' || t === 'number' || (t === 'string' && raw.equals.length >= 1 && raw.equals.length <= 128), 'invalid_gate', `claims[${i}].equals must be a boolean, number, or short string`);
    return { name: raw.name, equals: raw.equals };
  });
  let issuers;
  if (body.issuers !== undefined) {
    assert(Array.isArray(body.issuers) && body.issuers.length >= 1 && body.issuers.length <= MAX_ISSUERS, 'invalid_gate', `issuers must list 1–${MAX_ISSUERS} trusted issuer ids`);
    issuers = [...new Set(body.issuers.map((id, i) => {
      assert(typeof id === 'string' && ISSUER_ID_RE.test(id), 'invalid_gate', `issuers[${i}] is not a valid issuer id`);
      return id;
    }))];
  }
  return { doctype, namespace, claims, ...(issuers ? { issuers } : {}) };
}

/**
 * OpenID4VP 1.0 Digital Credentials API request for one gate, entry, and decision.
 * Passed to `navigator.credentials.get({ digital: { requests: [req] } })`.
 */
export async function digitalCredentialRequest({ gate, requestId, entry, decision = 'allow', salt, origin }) {
  const nonce = await answerChallenge({ requestId, entry, decision, salt });
  return {
    protocol: 'openid4vp-v1-unsigned',
    data: {
      response_type: 'vp_token',
      response_mode: 'dc_api',
      client_id: `web-origin:${origin}`,
      nonce,
      dcql_query: {
        credentials: [{
          id: 'cred_0',
          format: 'mso_mdoc',
          meta: { doctype_value: gate.doctype },
          claims: gate.claims.map(c => ({ path: [gate.namespace, c.name] }))
        }]
      }
    }
  };
}

/** Parse PEM or base64 DER certificate into bytes. */
function decodeCertBytes(value) {
  if (value instanceof Uint8Array) return value;
  const s = String(value).replace(/-----BEGIN CERTIFICATE-----/g, '').replace(/-----END CERTIFICATE-----/g, '').replace(/\s+/g, '');
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Load pinned trust roots from `env.DIGITAL_CREDENTIAL_TRUST_ROOTS` (JSON array of `{ id, name, spki_sha256?, cert? }`). */
async function loadTrustRoots(env) {
  const raw = env?.DIGITAL_CREDENTIAL_TRUST_ROOTS;
  if (!raw) return [];
  const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(list)) return [];
  const roots = [];
  for (const item of list) {
    if (!item || typeof item.id !== 'string' || typeof item.name !== 'string') continue;
    let hash = item.spki_sha256 ?? null;
    let spki = null;
    if (item.cert) {
      const parsed = parseCertificate(decodeCertBytes(item.cert));
      spki = parsed.spki;
      hash ??= await spkiSha256(spki);
    }
    if (hash) roots.push({ id: item.id, name: item.name, spki_sha256: hash, spki });
  }
  return roots;
}

/** Import an EC public key from SubjectPublicKeyInfo for COSE_Sign1 verification. */
async function importLeafEcSpki(spki, coseAlg) {
  const [alg] = children(parseOne(spki));
  const [keyOid, params] = children(alg);
  if (decodeOid(keyOid) !== '1.2.840.10045.2.1') fail('document signer certificate must hold an EC public key');
  const curve = SPKI_CURVES[decodeOid(params)];
  if (curve !== coseAlg.namedCurve) fail(`document signer curve ${curve ?? 'unknown'} does not match COSE alg (${coseAlg.namedCurve})`);
  return crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve }, false, ['verify']);
}

/** Import a COSE EC2 public key (from MSO deviceKeyInfo) for DeviceAuthentication verification. */
async function importCoseEcKey(coseKey, coseAlg) {
  if (!(coseKey instanceof Map) || coseKey.get(1) !== 2) fail('deviceKey must be a COSE EC2 public key');
  const crv = COSE_CURVES[coseKey.get(-1)];
  if (!crv || crv[0] !== coseAlg.namedCurve) fail('deviceKey curve does not match deviceSignature algorithm');
  const x = coseKey.get(-2); const y = coseKey.get(-3);
  if (!(x instanceof Uint8Array) || !(y instanceof Uint8Array) || x.length !== crv[1] || y.length !== crv[1]) fail('malformed deviceKey coordinates');
  return crypto.subtle.importKey('jwk', { kty: 'EC', crv: crv[0], x: b64u(x), y: b64u(y) }, { name: 'ECDSA', namedCurve: crv[0] }, false, ['verify']);
}

/** Verify a COSE_Sign1 structure `[protected, unprotected, payload, signature]` with detached payload override. */
async function verifyCoseSign1(sign1, { keyFor, detachedPayload = null, label }) {
  if (!Array.isArray(sign1) || sign1.length !== 4) fail(`${label} must be a COSE_Sign1 array`);
  const [protectedBytes, unprotected, payload, signature] = sign1;
  if (!(protectedBytes instanceof Uint8Array) || !(unprotected instanceof Map) || !(signature instanceof Uint8Array)) fail(`${label} has malformed COSE_Sign1 fields`);
  let protectedMap;
  try { protectedMap = protectedBytes.length ? decodeCbor(protectedBytes, { allowTags: true }) : new Map(); }
  catch { fail(`${label} protected header is not valid CBOR`); }
  if (!(protectedMap instanceof Map)) fail(`${label} protected header must be a map`);
  const algId = protectedMap.get(1);
  const coseAlg = COSE_ALGS[algId];
  if (!coseAlg) fail(`${label} uses unsupported COSE algorithm ${algId}`);
  if (signature.length !== coseAlg.size * 2) fail(`${label} signature length does not match ${coseAlg.namedCurve}`);
  const toSignPayload = detachedPayload ?? payload;
  if (!(toSignPayload instanceof Uint8Array)) fail(`${label} has no payload bytes`);
  const key = await keyFor({ protectedMap, unprotected, coseAlg });
  const sigStructure = encodeCbor(['Signature1', protectedBytes, new Uint8Array(0), toSignPayload]);
  const ok = await crypto.subtle.verify({ name: 'ECDSA', hash: coseAlg.hash }, key, signature, sigStructure);
  if (!ok) fail(`${label} signature verification failed`);
  return { protectedMap, unprotected, payload };
}

/** Extract `x5chain` (header 33) certificate bytes list from COSE headers. */
function extractX5Chain(protectedMap, unprotected) {
  const raw = unprotected.get(33) ?? protectedMap.get(33);
  if (raw instanceof Uint8Array) return [raw];
  if (Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_CHAIN && raw.every(c => c instanceof Uint8Array)) return raw;
  fail('issuerAuth is missing a valid x5chain certificate chain');
}

/** Verify an ISO 18013-5 issuer certificate chain against pinned trust roots. */
async function verifyIssuerChain(chainBytes, { roots, allowedIssuers, now }) {
  if (!roots.length) fail('no trusted digital credential issuers are configured on this server');
  let certs;
  try { certs = chainBytes.map(parseCertificate); } catch (e) { fail(`unreadable issuer certificate: ${e.message}`); }
  for (const cert of certs) {
    if (now + SKEW_MS < cert.notBefore || now - SKEW_MS > cert.notAfter) fail('issuer certificate is not valid at the current time');
  }
  try { requireCaChain(certs); } catch (e) { fail(e.message); }
  for (let i = 0; i < certs.length - 1; i++) {
    if (!await signedBy(certs[i], certs[i + 1].spki)) fail(`issuer certificate ${i} signature check failed`);
  }
  const top = certs[certs.length - 1];
  const topHash = await spkiSha256(top.spki);
  let matched = roots.find(r => r.spki_sha256 === topHash);
  if (!matched) {
    for (const root of roots) {
      if (root.spki && await signedBy(top, root.spki)) { matched = root; break; }
    }
  }
  if (!matched) fail('credential issuer is not in the pinned trust list');
  if (allowedIssuers?.length && !allowedIssuers.includes(matched.id)) fail(`issuer ${matched.id} is not allowed by this gate`);
  return { leaf: certs[0], issuer: { id: matched.id, name: matched.name } };
}

/** Decode an ISO-8601 date string (optionally CBOR tag 0 `tdate`) into epoch ms. */
function decodeMsoTime(val, field) {
  const s = val instanceof CborTag && val.tag === 0 ? val.value : val;
  if (typeof s !== 'string') fail(`MSO validityInfo.${field} must be an ISO-8601 string`);
  const ms = Date.parse(s);
  if (!Number.isFinite(ms)) fail(`MSO validityInfo.${field} is not a valid timestamp`);
  return ms;
}

/** Unwrap the base64url mdoc bytes from an OpenID4VP `vp_token` (string or DCQL map `{ cred_0: "..." }`). */
function unwrapVpToken(proof) {
  const token = proof?.vp_token;
  const b64 = typeof token === 'string' ? token : (token && typeof token === 'object' && typeof token.cred_0 === 'string' ? token.cred_0 : null);
  if (!b64 || b64.length > Math.ceil(MAX_VP_BYTES * 4 / 3) + 16) fail('digital_credential.vp_token is missing or too large');
  let bytes;
  try { bytes = unb64u(b64); } catch { fail('digital_credential.vp_token must be base64url'); }
  if (bytes.length === 0 || bytes.length > MAX_VP_BYTES) fail('digital_credential.vp_token has an invalid size');
  return bytes;
}

/** The document of the gate's doctype in a DeviceResponse: its issuer-signed and device-signed halves. */
function presentedDocument(raw, doctype) {
  let response;
  try { response = decodeCbor(raw, { allowTags: true }); } catch (e) { fail(`vp_token is not valid CBOR: ${e.message}`); }
  if (!(response instanceof Map)) fail('DeviceResponse must be a CBOR map');
  if (response.get('version') !== '1.0') fail('DeviceResponse.version must be "1.0"');
  const status = response.get('status');
  if (status !== undefined && status !== 0) fail(`DeviceResponse.status indicates failure (${status})`);
  const docs = response.get('documents');
  if (!Array.isArray(docs) || docs.length === 0) fail('DeviceResponse has no documents');
  const doc = docs.find(d => d instanceof Map && d.get('docType') === doctype);
  if (!doc) fail(`DeviceResponse does not contain a ${doctype} document`);
  const issuerSigned = doc.get('issuerSigned');
  const deviceSigned = doc.get('deviceSigned');
  if (!(issuerSigned instanceof Map) || !(deviceSigned instanceof Map)) fail('document must include issuerSigned and deviceSigned');
  return { issuerSigned, deviceSigned };
}

const isEncodedCbor = value => value instanceof CborTag && value.tag === 24 && value.value instanceof Uint8Array;

/** The Mobile Security Object a pinned issuer signed for this doctype, and that issuer. */
async function issuedSecurityObject(issuerAuth, { gate, env, now }) {
  const roots = await loadTrustRoots(env);
  let issuer;
  const { payload } = await verifyCoseSign1(issuerAuth, {
    label: 'issuerAuth',
    keyFor: async ({ protectedMap, unprotected, coseAlg }) => {
      const chain = await verifyIssuerChain(extractX5Chain(protectedMap, unprotected), { roots, allowedIssuers: gate.issuers, now });
      issuer = chain.issuer;
      return importLeafEcSpki(chain.leaf.spki, coseAlg);
    }
  });
  let mso;
  try {
    // ISO 18013-5 wraps the MobileSecurityObject inside CBOR tag 24 bstr.
    const outer = decodeCbor(payload, { allowTags: true });
    mso = isEncodedCbor(outer) ? decodeCbor(outer.value, { allowTags: true }) : outer;
  } catch (e) { fail(`MSO is not valid CBOR: ${e.message}`); }
  if (!(mso instanceof Map)) fail('MSO must be a CBOR map');
  if (mso.get('docType') !== gate.doctype) fail('MSO docType does not match gate doctype');
  return { mso, issuer };
}

function requireCurrent(mso, now) {
  const validity = mso.get('validityInfo');
  if (!(validity instanceof Map)) fail('MSO is missing validityInfo');
  const validFrom = decodeMsoTime(validity.get('validFrom'), 'validFrom');
  const validUntil = decodeMsoTime(validity.get('validUntil'), 'validUntil');
  if (now + SKEW_MS < validFrom || now - SKEW_MS > validUntil) fail('credential is expired or not yet valid');
}

/** The digests the MSO holds for a namespace's items, and their algorithm. */
function namespaceDigests(mso, namespace) {
  const algorithm = mso.get('digestAlgorithm');
  if (!DIGEST_ALGS.has(algorithm)) fail(`unsupported MSO digestAlgorithm ${algorithm}`);
  const all = mso.get('valueDigests');
  const digests = all instanceof Map ? all.get(namespace) : null;
  if (!(digests instanceof Map)) fail(`MSO has no valueDigests for ${namespace}`);
  return { algorithm, digests };
}

/** Verify holder DeviceAuthentication bound to this exact gate request's origin and nonce. */
async function verifyHolder(mso, deviceSigned, { gate, origin, ...request }) {
  const deviceKey = mso.get('deviceKeyInfo') instanceof Map ? mso.get('deviceKeyInfo').get('deviceKey') : null;
  const deviceAuth = deviceSigned.get('deviceAuth');
  const deviceSignature = deviceAuth instanceof Map ? deviceAuth.get('deviceSignature') : null;
  if (!deviceSignature) fail('deviceSigned.deviceAuth.deviceSignature is required');
  const nonce = await answerChallenge(request);
  const handover = ['OpenID4VPDCAPIHandover', await sha('SHA-256', encodeCbor([origin, nonce]))];
  const sessionTranscript = [null, null, handover];
  const sent = deviceSigned.get('nameSpaces');
  const nameSpaces = isEncodedCbor(sent) ? sent : new CborTag(24, sent instanceof Uint8Array ? sent : encodeCbor(new Map()));
  await verifyCoseSign1(deviceSignature, {
    label: 'deviceSignature',
    detachedPayload: encodeCbor(new CborTag(24, encodeCbor(['DeviceAuthentication', sessionTranscript, gate.doctype, nameSpaces]))),
    keyFor: async ({ coseAlg }) => importCoseEcKey(deviceKey, coseAlg)
  });
}

/** One disclosed IssuerSignedItem, once its bytes match the digest the issuer signed. */
async function checkedItem(item, { algorithm, digests }) {
  if (!isEncodedCbor(item) || !item.raw) fail('each IssuerSignedItem must be CBOR tag 24 encoded bytes');
  let decoded;
  try { decoded = decodeCbor(item.value, { allowTags: true }); } catch { fail('malformed IssuerSignedItem CBOR'); }
  if (!(decoded instanceof Map)) fail('IssuerSignedItem must be a map');
  const digestId = decoded.get('digestID');
  const expected = digests.get(digestId);
  if (!(expected instanceof Uint8Array)) fail(`MSO has no digest for digestID ${digestId}`);
  if (!equalBytes(await sha(algorithm, item.raw), expected)) fail(`IssuerSignedItem digest mismatch for digestID ${digestId}`);
  return decoded;
}

async function disclosedClaims(issuerSigned, namespace, signed) {
  const nsMap = issuerSigned.get('nameSpaces');
  const items = nsMap instanceof Map ? nsMap.get(namespace) : null;
  if (!Array.isArray(items) || items.length === 0) fail(`credential disclosed no items in ${namespace}`);
  const disclosed = new Map();
  for (const item of items) {
    const decoded = await checkedItem(item, signed);
    const id = decoded.get('elementIdentifier');
    if (typeof id === 'string') disclosed.set(id, decoded.get('elementValue'));
  }
  return disclosed;
}

function requireClaim({ name, equals }, disclosed) {
  if (!disclosed.has(name)) fail(`required claim ${name} was not disclosed`);
  const value = disclosed.get(name);
  if (equals !== undefined) {
    if (value !== equals) fail(`claim ${name} did not match required value`);
  } else if (name.startsWith('age_over_')) {
    if (value !== true) fail(`claim ${name} must be true`);
  } else if (value === null || value === undefined || value === '') {
    fail(`claim ${name} is empty`);
  }
}

/**
 * Verify an ISO 18013-5 mdoc presentation for a `digital_credential` gate request.
 * Returns ONLY `{ issuer: { id, name }, doctype }` — never any claim values or document bytes.
 */
export async function verifyDigitalCredential(proof, { gate, requestId, entry, decision, salt, origin, env, now }) {
  const { issuerSigned, deviceSigned } = presentedDocument(unwrapVpToken(proof), gate.doctype);
  const { mso, issuer } = await issuedSecurityObject(issuerSigned.get('issuerAuth'), { gate, env, now });
  requireCurrent(mso, now);
  const signed = namespaceDigests(mso, gate.namespace);
  await verifyHolder(mso, deviceSigned, { gate, origin, requestId, entry, decision, salt });
  // The values stay in this function: only the verified issuer and doctype are kept.
  const disclosed = await disclosedClaims(issuerSigned, gate.namespace, signed);
  for (const claim of gate.claims) requireClaim(claim, disclosed);
  return { issuer, doctype: gate.doctype };
}

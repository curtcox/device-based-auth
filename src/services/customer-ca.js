// Customer certificate authorities (task B6, done/customer_ca_mtls.md CA1): DBA makes an issuing
// CA key, hands the owner a certificate signing request, and checks the chain the owner's PKI
// signed before it issues device client certificates under it. The owner's root key never reaches
// DBA; DBA never takes a CA private key it did not make (owner decision 2026-12-13).
import { ApiError } from '../utils/errors.js';
import { tlv, seq, set, octets, bits, utf8, bool, explicit, integer, oid, children, parseOne, expectTag, decodeOid } from './der.js';
import { spki, pem } from './x509.js';
import { parseCertificate, basicConstraints, signedBy } from './attestation.js';
import { DAY, MINUTE } from '../utils/time.js';

/** Bounds on an uploaded chain: the signed CA certificate and up to 4 parents. */
export const CA_CHAIN = Object.freeze({ maxCerts: 5, maxCertBytes: 8192, maxPemBytes: 16384, minRemainingMs: DAY, skewMs: 5 * MINUTE });

const OID = {
  ecdsaSha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', o: '2.5.4.10', extensionRequest: '1.2.840.113549.1.9.14',
  basicConstraints: '2.5.29.19', keyUsage: '2.5.29.15', subjectKeyId: '2.5.29.14', extKeyUsage: '2.5.29.37', nameConstraints: '2.5.29.30',
  clientAuth: '1.3.6.1.5.5.7.3.2', anyExtendedKeyUsage: '2.5.29.37.0'
};
const NAME_ATTRIBUTES = { '2.5.4.3': 'CN', '2.5.4.10': 'O', '2.5.4.11': 'OU', '2.5.4.6': 'C', '2.5.4.8': 'ST', '2.5.4.7': 'L' };
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const invalid = (check, message) => new ApiError(400, 'ca_chain_invalid', `The certificate chain was refused: ${message}`, { check });

/** A new issuing CA key pair (P-256): { privateKey, publicJwk, privateJwk } (the JWK is sealed by the caller). */
export async function makeCaKey() {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const privateJwk = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const { kty, crv, x, y } = privateJwk;
  return { privateKey: pair.privateKey, publicJwk: { kty, crv, x, y }, privateJwk };
}

/** A Name of O (optional) and CN, the order the device CA already uses. */
function caSubject({ cn, o }) {
  return seq(...(o ? [set(seq(oid(OID.o), utf8(o)))] : []), set(seq(oid(OID.cn), utf8(cn))));
}

/**
 * A PKCS#10 certificate signing request for the CA key, asking (extensionRequest) for
 * basicConstraints CA with pathLen 0 and keyUsage keyCertSign + cRLSign, so `openssl x509 -req
 * -copy_extensions copy` or any CA tool keeps them. Returns { der, pem }.
 */
export async function caCsr({ publicJwk, privateKey, cn, o }) {
  const requested = seq(
    seq(oid(OID.basicConstraints), bool(true), octets(seq(bool(true), integer(Uint8Array.of(0))))),
    seq(oid(OID.keyUsage), bool(true), octets(tlv(0x03, Uint8Array.of(1, 0x06)))));
  const info = seq(integer(Uint8Array.of(0)), caSubject({ cn, o }), spki(publicJwk),
    explicit(0, seq(oid(OID.extensionRequest), set(requested))));
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, info));
  const der = seq(info, seq(oid(OID.ecdsaSha256)), bits(seq(integer(raw.slice(0, 32)), integer(raw.slice(32)))));
  return { der, pem: pem(der, 'CERTIFICATE REQUEST') };
}

/** The certificates in a PEM text, in order, as DER. */
export function pemCertificates(text) {
  if (typeof text !== 'string' || text.length > CA_CHAIN.maxPemBytes) throw invalid('format', `chain must be PEM text of at most ${CA_CHAIN.maxPemBytes} bytes`);
  const blocks = [...text.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]*?)-----END CERTIFICATE-----/g)];
  if (!blocks.length) throw invalid('format', 'no PEM CERTIFICATE blocks found');
  if (blocks.length > CA_CHAIN.maxCerts) throw invalid('format', `at most ${CA_CHAIN.maxCerts} certificates (the signed CA certificate first, then its parents)`);
  return blocks.map((m, i) => {
    let der;
    try { der = Uint8Array.from(atob(m[1].replace(/\s+/g, '')), c => c.charCodeAt(0)); } catch { throw invalid('format', `certificate ${i} is not base64`); }
    if (der.length > CA_CHAIN.maxCertBytes) throw invalid('format', `certificate ${i} is larger than ${CA_CHAIN.maxCertBytes} bytes`);
    return der;
  });
}

/** A Name as "CN=…, O=…" for display (unknown attributes by OID). */
export function nameText(nameDer) {
  try {
    return children(parseOne(nameDer)).flatMap(rdn => children(rdn).map(atv => {
      const [type, value] = children(atv);
      const id = decodeOid(type);
      return `${NAME_ATTRIBUTES[id] ?? id}=${new TextDecoder().decode(value.content)}`;
    })).join(', ');
  } catch { return '(unreadable name)'; }
}

const equalBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

function keyCertSign(cert) {
  const value = cert.extensions.get(OID.keyUsage);
  if (!value) return true;
  const usage = expectTag(parseOne(value), 3, 'KeyUsage').content;
  return !!((usage[1] ?? 0) & 0x04);
}

function allowsClientAuth(cert) {
  const value = cert.extensions.get(OID.extKeyUsage);
  if (!value) return true;
  const purposes = children(expectTag(parseOne(value), 16, 'ExtKeyUsage')).map(decodeOid);
  return purposes.includes(OID.clientAuth) || purposes.includes(OID.anyExtendedKeyUsage);
}

/**
 * Name constraints DBA's device certificates cannot be checked against: URI subtrees (a URN has
 * no host, RFC 5280 §4.2.1.10) and directory names (the device CN is DBA's device id). DNS, email
 * and IP subtrees do not touch certificates that carry none of those names.
 */
function unsupportedNameConstraint(cert) {
  const value = cert.extensions.get(OID.nameConstraints);
  if (!value) return null;
  for (const subtrees of children(expectTag(parseOne(value), 16, 'NameConstraints'))) {
    for (const subtree of children(subtrees)) {
      const base = children(subtree)[0];
      if (base.cls === 2 && (base.tag === 6 || base.tag === 4)) return base.tag === 6 ? 'URI' : 'directory name';
    }
  }
  return null;
}

/** Refuse a certificate that may not sign the ones below it, DBA's device certificate included. */
function checkCaConstraints(cert, i) {
  let constraints;
  try { constraints = basicConstraints(cert); } catch (error) { throw invalid('constraints', `certificate ${i}: unreadable basicConstraints (${error.message})`); }
  if (!constraints?.ca) throw invalid('constraints', `certificate ${i} is not a CA certificate (basicConstraints CA:TRUE)`);
  // Below certificate i are i CA certificates of this chain, then DBA's device certificate.
  if (constraints.pathLen !== null && constraints.pathLen < i) throw invalid('constraints', `certificate ${i}'s pathLenConstraint ${constraints.pathLen} does not allow ${i} CA certificate(s) below it`);
  try {
    if (!keyCertSign(cert)) throw invalid('constraints', `certificate ${i}'s keyUsage does not allow keyCertSign`);
    if (!allowsClientAuth(cert)) throw invalid('constraints', `certificate ${i}'s extKeyUsage does not include clientAuth`);
    const unsupported = unsupportedNameConstraint(cert);
    if (unsupported) throw invalid('name_constraints', `certificate ${i} has ${unsupported} name constraints, which DBA's device certificates (device id and urn:devicebasedauth: URIs) cannot satisfy`);
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw invalid('constraints', `certificate ${i}: unreadable extension (${error.message})`);
  }
}

/** Refuse certificate `i` unless `parent` (the next one, or itself when self-signed) issued it. */
async function checkSignedBy(cert, i, parent) {
  if (!equalBytes(cert.issuer, parent.subject)) throw invalid('signature', `certificate ${i}'s issuer is not certificate ${i + 1}'s subject`);
  let ok = false;
  try { ok = await signedBy(cert, parent.spki); } catch (error) { throw invalid('signature', `certificate ${i}: ${error.message}`); }
  if (!ok) throw invalid('signature', `certificate ${i} is not signed by ${parent === cert ? 'its own key' : `certificate ${i + 1}`}`);
}

/**
 * The CA certificate's own key identifier, or null. Device certificates name the CA by it (openssl
 * and most CA tools make it a SHA-1 of the key; a different one in authorityKeyIdentifier fails
 * chain building).
 */
function keyIdentifier(cert) {
  try {
    const ski = cert.extensions.get(OID.subjectKeyId);
    return ski ? expectTag(parseOne(ski), 4, 'SubjectKeyIdentifier').content : null;
  } catch { throw invalid('constraints', 'certificate 0: unreadable subjectKeyIdentifier'); }
}

/**
 * Check an uploaded chain for the CA whose key DBA made (done/customer_ca_mtls.md §4): the first
 * certificate is for that key, every certificate may sign the ones below it (with the device
 * certificate DBA will add at the bottom), each is signed by the next, all are valid now and the
 * CA certificate for at least another day. Returns { certificates: [DER], summary, not_after,
 * subject, key_id } (key_id: the CA certificate's subjectKeyIdentifier, or null).
 * Throws ApiError 400 ca_chain_invalid with `check` naming what failed.
 */
export async function checkCaChain({ chain, publicJwk, now = Date.now() }) {
  const ders = pemCertificates(chain);
  const certs = ders.map((der, i) => { try { return parseCertificate(der); } catch (error) { throw invalid('format', `certificate ${i} is not an X.509 certificate (${error.message})`); } });
  if (!equalBytes(certs[0].spki, spki(publicJwk))) throw invalid('key', 'the first certificate is not for this CA\'s key (sign the CSR DBA gave you)');
  for (const [i, cert] of certs.entries()) {
    checkCaConstraints(cert, i);
    if (cert.notBefore > now + CA_CHAIN.skewMs || cert.notAfter <= now) throw invalid('validity', `certificate ${i} is not valid now (${new Date(cert.notBefore).toISOString()} to ${new Date(cert.notAfter).toISOString()})`);
    const parent = certs[i + 1] ?? (equalBytes(cert.issuer, cert.subject) ? cert : null);
    if (parent) await checkSignedBy(cert, i, parent); // else the last given certificate, issued by a trust anchor not uploaded
  }
  if (certs[0].notAfter < now + CA_CHAIN.minRemainingMs) throw invalid('validity', 'the CA certificate must be valid for at least another day');
  const summary = await Promise.all(certs.map(async (cert, i) => ({
    subject: nameText(cert.subject), issuer: nameText(cert.issuer), not_after: Math.floor(cert.notAfter / 1000),
    sha256: hex(new Uint8Array(await crypto.subtle.digest('SHA-256', ders[i])))
  })));
  return { certificates: ders, summary, not_after: certs[0].notAfter, subject: certs[0].subject, key_id: keyIdentifier(certs[0]) };
}


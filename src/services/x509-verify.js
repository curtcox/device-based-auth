/**
 * X.509 certificate parsing and chain signature verification over DER (der.js) and WebCrypto.
 * Shared by key attestation (Android, Apple, TPM), customer CAs, digital credentials and Sigstore.
 */
import { ApiError } from '../utils/errors.js';
import { children, parseOne, expectTag, decodeOid, decodeSmallInt, integerHex, decodeTime, rawEcdsa } from './der.js';

const SIGNATURE_ALGORITHMS = {
  '1.2.840.113549.1.1.11': { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
  '1.2.840.113549.1.1.12': { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-384' },
  '1.2.840.113549.1.1.13': { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-512' },
  '1.2.840.10045.4.3.2': { name: 'ECDSA', hash: 'SHA-256' },
  '1.2.840.10045.4.3.3': { name: 'ECDSA', hash: 'SHA-384' },
  '1.2.840.10045.4.3.4': { name: 'ECDSA', hash: 'SHA-512' }
};
const CURVES = { '1.2.840.10045.3.1.7': ['P-256', 32], '1.3.132.0.34': ['P-384', 48], '1.3.132.0.35': ['P-521', 66] };
export const invalid = message => new ApiError(400, 'invalid_attestation', `Key attestation rejected: ${message}`);

/** Parse the parts of an X.509 certificate this check needs. */
export function parseCertificate(der) {
  const cert = parseOne(der);
  const [tbs, sigAlg, sigValue] = children(expectTag(cert, 16, 'Certificate'));
  const fields = children(expectTag(tbs, 16, 'TBSCertificate'));
  let i = 0;
  if (fields[0].cls === 2 && fields[0].tag === 0) i++; // [0] version
  const serial = integerHex(fields[i++]);
  i++; // signature algorithm (repeated in the outer certificate)
  const issuer = fields[i++].raw;
  const [notBefore, notAfter] = children(expectTag(fields[i++], 16, 'Validity')).map(decodeTime);
  const subject = fields[i++].raw;
  const spki = expectTag(fields[i++], 16, 'SubjectPublicKeyInfo');
  const extensions = new Map();
  for (; i < fields.length; i++) {
    if (fields[i].cls !== 2 || fields[i].tag !== 3) continue;
    for (const ext of children(expectTag(children(fields[i])[0], 16, 'Extensions'))) {
      const parts = children(ext);
      const id = decodeOid(parts[0]);
      if (extensions.has(id)) throw new Error('duplicate extension');
      extensions.set(id, expectTag(parts.at(-1), 4, 'extension value').content);
    }
  }
  const signatureBits = expectTag(sigValue, 3, 'BIT STRING').content;
  if (signatureBits[0] !== 0) throw new Error('signature has unused bits');
  return { serial, issuer, subject, notBefore, notAfter, spki: spki.raw, tbs: tbs.raw, signatureAlgorithm: decodeOid(children(sigAlg)[0]), signature: signatureBits.subarray(1), extensions };
}

/**
 * A certificate's basicConstraints: null when absent, else { ca, pathLen } (pathLen null when
 * unlimited). Throws on a malformed extension.
 */
export function basicConstraints(cert) {
  const value = cert.extensions.get('2.5.29.19');
  if (!value) return null;
  let ca = false; let pathLen = null;
  for (const item of children(expectTag(parseOne(value), 16, 'BasicConstraints'))) {
    if (item.tag === 1 && item.cls === 0) ca = item.content.length === 1 && item.content[0] !== 0;
    else if (item.tag === 2 && item.cls === 0) pathLen = decodeSmallInt(item);
    else throw new Error('malformed basicConstraints');
  }
  return { ca, pathLen };
}

/**
 * Require every certificate above the leaf to be a CA allowed to sign certificates (basicConstraints
 * cA, keyCertSign when keyUsage is present) within its pathLenConstraint, as RFC 5280 §6.1.4 does.
 * A signature check alone would let any certificate's key, such as a TPM attestation key that
 * signs whatever it is given, issue a "leaf" for a software key. Throws invalid_attestation.
 */
export function requireCaChain(certs) {
  for (let i = 1; i < certs.length; i++) {
    let constraints; let usage;
    try {
      constraints = basicConstraints(certs[i]);
      const keyUsage = certs[i].extensions.get('2.5.29.15');
      usage = keyUsage ? expectTag(parseOne(keyUsage), 3, 'KeyUsage').content : null;
    } catch (error) { throw invalid(`certificate ${i}: unreadable constraints (${error.message})`); }
    if (!constraints?.ca) throw invalid(`certificate ${i} is not a CA certificate`);
    // keyCertSign is bit 5: the 0x04 bit of the first byte after the unused-bits count.
    if (usage && !((usage[1] ?? 0) & 0x04)) throw invalid(`certificate ${i} may not sign certificates`);
    // CA certificates below this one (the leaf does not count).
    if (constraints.pathLen !== null && constraints.pathLen < i - 1) throw invalid(`certificate ${i} allows a shorter chain than this one`);
  }
}

/** Import a certificate's SubjectPublicKeyInfo for verifying signatures made with `algorithm`. */
async function importSpki(spki, algorithm) {
  const [alg] = children(parseOne(spki));
  const [keyOid, params] = children(alg);
  const keyType = decodeOid(keyOid);
  if (keyType === '1.2.840.113549.1.1.1' && algorithm.name === 'RSASSA-PKCS1-v1_5') {
    return { key: await crypto.subtle.importKey('spki', spki, { name: algorithm.name, hash: algorithm.hash }, false, ['verify']) };
  }
  if (keyType === '1.2.840.10045.2.1' && algorithm.name === 'ECDSA') {
    const curve = CURVES[decodeOid(params)];
    if (!curve) throw new Error('unsupported curve');
    return { key: await crypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: curve[0] }, false, ['verify']), size: curve[1] };
  }
  throw new Error('key and signature algorithms do not match');
}

/** True when `cert` was signed by the key in `issuerSpki`. */
export async function signedBy(cert, issuerSpki) {
  const algorithm = SIGNATURE_ALGORITHMS[cert.signatureAlgorithm];
  if (!algorithm) throw new Error(`unsupported signature algorithm ${cert.signatureAlgorithm}`);
  const { key, size } = await importSpki(issuerSpki, algorithm);
  const signature = algorithm.name === 'ECDSA' ? rawEcdsa(cert.signature, size) : cert.signature;
  return crypto.subtle.verify(algorithm.name === 'ECDSA' ? { name: 'ECDSA', hash: algorithm.hash } : algorithm.name, key, signature, cert.tbs);
}

/**
 * Check that each certificate is signed by the next and the last by one of `roots`
 * (SubjectPublicKeyInfo DERs). `reject(message)` makes the error to throw; `unsigned(i)` and
 * `unrooted` are its messages for a certificate the next did not sign and for another root.
 */
export async function requireRootedChain(certs, roots, { reject, unsigned, unrooted }) {
  let problem = null;
  try {
    for (let i = 0; i < certs.length - 1 && !problem; i++) if (!await signedBy(certs[i], certs[i + 1].spki)) problem = unsigned(i);
    if (!problem && !await signedByAny(certs.at(-1), roots)) problem = unrooted;
  } catch (error) { problem = `unverifiable signature (${error.message})`; }
  if (problem) throw reject(problem);
}

/** True when one of `roots` signed `cert`; a root whose key cannot have is passed over. */
export async function signedByAny(cert, roots) {
  for (const root of roots) if (await signedBy(cert, root).catch(() => false)) return true;
  return false;
}

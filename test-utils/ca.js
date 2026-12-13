// A customer's PKI for tests of customer CAs (task B6): a P-256 root that signs the CA certificate
// for the key DBA made, as the owner's own CA tooling would after reading DBA's CSR.
import { seq, set, utf8, bool, explicit, integer, oid, time, octets, bits, tlv } from '../src/services/der.js';
import { spki, pem } from '../src/services/x509.js';
import { unb64u } from '../packages/verify/src/jose.js';

const OID = { ecdsaSha256: '1.2.840.10045.4.3.2', cn: '2.5.4.3', subjectKeyId: '2.5.29.14', authorityKeyId: '2.5.29.35', basicConstraints: '2.5.29.19', keyUsage: '2.5.29.15', extKeyUsage: '2.5.29.37', serverAuth: '1.3.6.1.5.5.7.3.1' };
const DAY = 86400000;
const name = cn => seq(set(seq(oid(OID.cn), utf8(cn))));
const ext = (id, value, critical = true) => seq(oid(id), ...(critical ? [bool(true)] : []), octets(value));
// Key identifiers as openssl makes them (RFC 5280 §4.2.1.2 method 1, SHA-1 of the public key),
// not as DBA does (src/services/x509.js keyId), so tests see that device certificates use the CA's.
const keyId = async jwk => new Uint8Array(await crypto.subtle.digest('SHA-1', Uint8Array.from([4, ...unb64u(jwk.x), ...unb64u(jwk.y)])));

async function signed(tbs, privateKey) {
  const raw = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, tbs));
  return seq(tbs, seq(oid(OID.ecdsaSha256)), bits(seq(integer(raw.slice(0, 32)), integer(raw.slice(32)))));
}

/**
 * A certificate for `publicJwk` named `subject`, signed by `issuer` ({ name, privateKey, publicJwk }),
 * or by `privateKey` itself when absent. Options: ca (default true), pathLen, eku (an OID list),
 * notBefore, notAfter. Key identifiers are openssl's, as `-x509_strict` wants them present.
 */
export async function certificate({ subject, publicJwk, issuer, privateKey, ca = true, pathLen, eku, notBefore = Date.now() - DAY, notAfter = Date.now() + 365 * DAY }) {
  const constraints = ca ? seq(bool(true), ...(pathLen === undefined ? [] : [integer(Uint8Array.of(pathLen))])) : seq();
  const tbs = seq(explicit(0, integer(Uint8Array.of(2))), integer(crypto.getRandomValues(new Uint8Array(8)).map((b, i) => i ? b : (b & 0x7f) | 1)),
    seq(oid(OID.ecdsaSha256)), name(issuer?.name ?? subject), seq(time(notBefore), time(notAfter)), name(subject), spki(publicJwk),
    explicit(3, seq(ext(OID.basicConstraints, constraints), ext(OID.keyUsage, tlv(0x03, Uint8Array.of(1, 0x06))),
      ...(eku ? [ext(OID.extKeyUsage, seq(...eku.map(id => oid(id))))] : []),
      ext(OID.subjectKeyId, octets(await keyId(publicJwk)), false),
      ext(OID.authorityKeyId, seq(tlv(0x80, await keyId(issuer?.publicJwk ?? publicJwk))), false))));
  return pem(await signed(tbs, issuer?.privateKey ?? privateKey));
}

/** A self-signed root: { name, privateKey, publicJwk, pem }. */
export async function makeRoot(cn = 'Example Fleet Root') {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', pair.publicKey);
  const publicJwk = { kty, crv, x, y };
  return { name: cn, privateKey: pair.privateKey, publicJwk, pem: await certificate({ subject: cn, publicJwk, privateKey: pair.privateKey, pathLen: 1 }) };
}

/** The chain an owner uploads: the CA certificate for DBA's key, signed by `root`, then the root. */
export async function signedChain(root, ca, options = {}) {
  return await certificate({ subject: options.subject ?? `${ca.label} (DBA)`, publicJwk: ca.public_jwk, issuer: root, pathLen: 0, ...options }) + root.pem;
}

export { OID as TEST_CA_OID };

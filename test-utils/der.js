// DER encodings only tests need, to build what devices and certificate authorities send.
import { concat, integer, seq, tlv } from '../src/services/der.js';

/** A context-specific EXPLICIT tag of any number (multi-byte for numbers ≥ 31, as Android uses). */
export function contextTag(number, ...content) {
  if (number < 31) return tlv(0xa0 | number, ...content);
  const n = [number & 0x7f]; let rest = number >> 7;
  while (rest > 0) { n.unshift(0x80 | (rest & 0x7f)); rest >>= 7; }
  // tlv() writes a one-byte tag, so take its length and value and put the long tag in front.
  return concat(Uint8Array.of(0xbf, ...n), tlv(0, ...content).subarray(1));
}

/** A small non-negative INTEGER (or ENUMERATED with tag 0x0a). */
export function smallInt(n, tag = 0x02) {
  const bytes = []; do { bytes.unshift(n & 0xff); n = Math.floor(n / 256); } while (n > 0);
  if (bytes[0] & 0x80) bytes.unshift(0);
  return tlv(tag, Uint8Array.from(bytes));
}

/** A raw P-256 signature (r then s, 64 bytes) as the SEQUENCE of two integers certificates carry. */
export const derSignature = raw => seq(integer(raw.slice(0, 32)), integer(raw.slice(32)));

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** The bytes of a TOTP secret as an authenticator app reads it (RFC 4648 base32, no padding). */
export function unbase32(text) {
  const bits = [...text].map(c => ALPHABET.indexOf(c).toString(2).padStart(5, '0')).join('');
  return Uint8Array.from(bits.match(/.{8}/g), byte => parseInt(byte, 2));
}

/** Byte helpers for formats that do not use base64url (that is packages/verify/src/jose.js). */

/** Same length and same bytes. Not constant-time: for public values, never for a secret. */
export const equalBytes = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

/** Bytes of standard base64; throws on anything else. */
export const fromBase64 = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));

/** Lowercase hex of a Uint8Array or an ArrayBuffer. */
export const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

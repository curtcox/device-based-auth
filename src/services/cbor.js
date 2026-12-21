// Minimal CBOR (RFC 8949) decoder for Apple App Attest attestation objects (attestation.js):
// unsigned and negative integers, byte and text strings, arrays, maps, false/true/null.
// Definite lengths only, no tags or floats, bounded depth and size: anything else throws.
// Maps become JS Maps keyed by their (string or number) keys.

const MAX_DEPTH = 16;
const MAX_ITEMS = 1024;
/** Major type 7: the simple values read here, by their code. */
const SIMPLE = { 20: false, 21: true, 22: null };

/** A CBOR tagged item (major type 6), carrying its raw encoded bytes for digest checks (e.g. mdoc tag 24). */
export class CborTag {
  constructor(tag, value, raw = null) { this.tag = tag; this.value = value; this.raw = raw; }
}

/**
 * Decode one CBOR item filling the whole buffer.
 * @param {Uint8Array} bytes
 * @param {{ allowTags?: boolean }} [opts]
 * @returns {*}
 */
export function decodeCbor(bytes, opts = {}) {
  const { value, length } = decodeCborPrefix(bytes, opts);
  if (length !== bytes.length) throw new Error('malformed CBOR: trailing bytes');
  return value;
}

/**
 * Decode the CBOR item at the start of a buffer, returning it and the bytes it took (WebAuthn
 * authenticator data puts a COSE key in the middle of other bytes).
 * @param {Uint8Array} bytes
 * @param {{ allowTags?: boolean }} [opts]
 * @returns {{ value: *, length: number }}
 */
export function decodeCborPrefix(bytes, { allowTags = false } = {}) {
  let at = 0;
  const fail = message => { throw new Error(`malformed CBOR: ${message}`); };
  const take = n => {
    if (n > bytes.length - at) fail('truncated');
    const out = bytes.subarray(at, at + n); at += n; return out;
  };
  const argument = info => {
    if (info < 24) return info;
    if (info === 24) return take(1)[0];
    if (info === 25) { const b = take(2); return b[0] * 256 + b[1]; }
    if (info === 26) { const b = take(4); return ((b[0] * 256 + b[1]) * 256 + b[2]) * 256 + b[3]; }
    if (info === 27) {
      const b = take(8); let n = 0;
      for (const byte of b) n = n * 256 + byte;
      if (n > Number.MAX_SAFE_INTEGER) fail('integer too large');
      return n;
    }
    return fail('indefinite lengths are not supported');
  };
  const array = (n, depth) => {
    if (n > MAX_ITEMS) fail('array too long');
    const out = [];
    for (let i = 0; i < n; i++) out.push(item(depth));
    return out;
  };
  const map = (n, depth) => {
    if (n > MAX_ITEMS) fail('map too long');
    const out = new Map();
    for (let i = 0; i < n; i++) {
      const key = item(depth);
      if (typeof key !== 'string' && typeof key !== 'number') fail('map keys must be strings or integers');
      if (out.has(key)) fail('duplicate map key');
      out.set(key, item(depth));
    }
    return out;
  };
  const item = depth => {
    if (depth > MAX_DEPTH) fail('nested too deeply');
    const start = at;
    const first = take(1)[0];
    const major = first >> 5; const info = first & 0x1f;
    if (major === 7) return info in SIMPLE ? SIMPLE[info] : fail('unsupported simple value');
    const n = argument(info);
    switch (major) {
      case 0: return n;
      case 1: return -1 - n;
      case 2: return take(n).slice();
      case 3: return new TextDecoder('utf-8', { fatal: true }).decode(take(n));
      case 4: return array(n, depth + 1);
      case 5: return map(n, depth + 1);
      case 6: {
        if (!allowTags) return fail('tags are not supported');
        const inner = item(depth + 1);
        return new CborTag(n, inner, bytes.subarray(start, at));
      }
      default: return fail('tags are not supported');
    }
  };
  const value = item(0);
  return { value, length: at };
}

function cborHead(major, n) {
  const hi = major << 5;
  if (n < 24) return Uint8Array.of(hi | n);
  if (n < 256) return Uint8Array.of(hi | 24, n);
  if (n < 65536) return Uint8Array.of(hi | 25, n >> 8, n & 0xff);
  if (n < 0x100000000) return Uint8Array.of(hi | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
  const big = BigInt(n);
  return Uint8Array.of(hi | 27, Number((big >> 56n) & 0xffn), Number((big >> 48n) & 0xffn), Number((big >> 40n) & 0xffn), Number((big >> 32n) & 0xffn), Number((big >> 24n) & 0xffn), Number((big >> 16n) & 0xffn), Number((big >> 8n) & 0xffn), Number(big & 0xffn));
}

function joinBytes(parts) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/**
 * Encode a JS value (integers, booleans, null, Uint8Array, strings, arrays, Maps, plain objects, CborTag) to definite-length CBOR.
 * @param {*} value
 * @returns {Uint8Array}
 */
export function encodeCbor(value) {
  if (value === null) return Uint8Array.of(0xf6);
  if (value === false) return Uint8Array.of(0xf4);
  if (value === true) return Uint8Array.of(0xf5);
  if (value instanceof CborTag) return joinBytes([cborHead(6, value.tag), encodeCbor(value.value)]);
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw new Error('CBOR encoder supports only safe integers');
    return value >= 0 ? cborHead(0, value) : cborHead(1, -1 - value);
  }
  if (value instanceof Uint8Array) return joinBytes([cborHead(2, value.length), value]);
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    return joinBytes([cborHead(3, bytes.length), bytes]);
  }
  if (Array.isArray(value)) return joinBytes([cborHead(4, value.length), ...value.map(encodeCbor)]);
  if (value instanceof Map || (typeof value === 'object' && value !== null)) {
    const entries = value instanceof Map ? [...value.entries()] : Object.entries(value);
    return joinBytes([cborHead(5, entries.length), ...entries.flatMap(([k, v]) => [encodeCbor(k), encodeCbor(v)])]);
  }
  throw new Error(`CBOR encoder cannot encode ${typeof value}`);
}

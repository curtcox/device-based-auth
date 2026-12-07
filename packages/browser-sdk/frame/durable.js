/**
 * Durable gate requests (frame 1.4, spec/frame.md §5.5): what the frame keeps about a request a
 * gate has not decided yet, so the embedder can ask again later (after a reload, hours on) and
 * the frame sends exactly the request the gate was asked about. Pure functions; the session keeps
 * the records in the embedder's slot.
 */
import { b64u } from '../../verify/src/jose.js';

/** A gate request id as DBA makes them (src/utils/ids.js randomId('gtr')). */
export const GATE_REQUEST = /^gtr_[0-9A-Z]{1,64}$/;
/** An approval must be used within five minutes of the last answer (src/durable-objects/gate-requests.js). */
export const APPROVED_TTL_S = 300;
/** Status reads per gate request: at most one per this many seconds; sooner ones get the last answer. */
export const STATUS_INTERVAL_S = 2;
const MISSING_MAX = 200;

/** SHA-256 of a request body as base64url (an absent body hashes as empty). */
export async function bodyDigest(body) {
  let bytes;
  if (body === undefined || body === null) bytes = new Uint8Array(0);
  else if (typeof body === 'string') bytes = new TextEncoder().encode(body);
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body);
  else if (ArrayBuffer.isView(body)) bytes = new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  else bytes = new Uint8Array(await body.arrayBuffer());
  return b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)));
}

/** The Idempotency-Key header of checked request headers, in any case, or null. */
export function idempotencyKey(headers) {
  const name = Object.keys(headers).find(key => key.toLowerCase() === 'idempotency-key');
  return name ? headers[name] : null;
}

/** Headers with the Idempotency-Key replaced by `key` (removed when null). */
export function withIdempotencyKey(headers, key) {
  const out = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'idempotency-key'));
  if (key) out['Idempotency-Key'] = key;
  return out;
}

/** The record kept for a pending gate request. `gate` is the audience's gate_request object. */
export function newRecord({ gate, cid, checked, digest, nowS }) {
  const deadline = Number.isSafeInteger(gate.deadline) && gate.deadline > nowS ? gate.deadline : nowS + 300;
  return {
    gate_request: gate.id, cid, method: checked.method, url: checked.url, body_sha256: digest,
    idempotency_key: idempotencyKey(checked.headers), created_at: nowS, expires_at: deadline,
    not_before: nowS + Math.min(60, Math.max(1, Number(gate.retry_after) || 2))
  };
}

/** Is a record still worth keeping (its gates may decide, or an approval may still be used)? */
export const recordLive = (record, nowS) => record.expires_at + APPROVED_TTL_S > nowS;

/** Does a checked request equal the one a record was made for? */
export const sameRequest = (record, checked, digest) => record.method === checked.method && record.url === checked.url && record.body_sha256 === digest;

/**
 * Bounded plain text on what the gates still owe, from DBA's view of the request
 * (src/durable-objects/gate-requests.js visibleRequest): "1 of 2 gate entries waiting; decided by
 * 2026-12-08 09:00 UTC". Empty once settled.
 */
export function missingText(view) {
  if (view?.status !== 'pending' || !Array.isArray(view.entries)) return '';
  const waiting = view.entries.filter(e => !e?.outcome);
  const deadlines = waiting.map(e => e.deadline).filter(Number.isFinite);
  const by = deadlines.length ? `; decided by ${new Date(Math.max(...deadlines)).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '';
  return `${waiting.length} of ${view.entries.length} gate ${view.entries.length === 1 ? 'entry' : 'entries'} waiting${by}`.slice(0, MISSING_MAX);
}

/** The latest entry deadline in a view, in seconds, or null. */
export function viewExpiresAt(view) {
  const deadlines = (view?.entries || []).map(e => e?.deadline).filter(Number.isFinite);
  return deadlines.length ? Math.ceil(Math.max(...deadlines) / 1000) : null;
}

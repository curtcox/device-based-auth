/**
 * Rotating refresh tokens with a short reuse grace window (OAuth 2.0 Security BCP §4.14.2).
 *
 * A rotated refresh token presented again normally means a copy leaked, and the connection is
 * revoked. But AI clients also present one twice without any leak: Claude serves claude.ai,
 * Desktop, mobile and Cowork from one connection, so two refreshes race, and a refresh whose
 * answer was lost in transit is retried with the token it already spent. Revoking for those made
 * people reconnect by hand.
 *
 * So the predecessor of the current token stays acceptable for REFRESH_REUSE_GRACE_MS after the
 * rotation, as long as its successor has not been used yet. The API derives each successor
 * deterministically from its predecessor (src/api/mcp-oauth.js successorNonce), so a replay inside
 * the window gets exactly the same successor, and racing clients converge on one token. Outside
 * the window, or once the successor has itself been rotated, reuse still revokes.
 */
import { MINUTE } from '../../utils/time.js';
export const REFRESH_REUSE_GRACE_MS = 2 * MINUTE;

/**
 * Classify a presented refresh token against its stored slot `{ hash, at, prev? }`.
 * `current` is the digest stored before any refresh (a key record's first token), when no slot exists.
 * @returns {'current' | 'replay' | 'reused'}
 */
export function classifyRefresh(slot, { hash, new_hash, current, now }) {
  if ((slot?.hash ?? current) === hash) return 'current';
  if (slot?.prev === hash && slot.hash === new_hash && now - slot.at <= REFRESH_REUSE_GRACE_MS) return 'replay';
  return 'reused';
}

/** The slot after a rotation from `hash` to `new_hash` (a stable token keeps no predecessor). */
export function rotatedSlot(hash, new_hash, now) {
  return hash === new_hash ? { hash, at: now } : { hash: new_hash, at: now, prev: hash };
}

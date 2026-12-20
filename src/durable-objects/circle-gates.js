/** B19: one person-owned circle, with consented approvers on their own DBA accounts.
 * On everywhere since the owner's 2026-12-17 decision; the `circles` flag turns it off.
 */
import { assert } from '../utils/errors.js';
import { flagEnabled } from '../providers/registry.js';
import { DAY, DAY_SECONDS } from '../utils/time.js';

export const CIRCLE_LIMITS = Object.freeze({ members: 25, invitations: 25, threshold: 5, invitationMs: 2 * DAY, weakeningMs: DAY });
export const circleConsentKey = (owner, gate) => `circle-consent:${owner}:${gate}`;
export const circleGatesAvailable = env => flagEnabled(env, 'circles');

export function cleanCircleInput(body, env) {
  assert(circleGatesAvailable(env), 'gate_kind_not_available', 'Circle gates are not available on this server', 400);
  assert(Number.isSafeInteger(body.n ?? 1) && (body.n ?? 1) >= 1 && (body.n ?? 1) <= CIRCLE_LIMITS.threshold, 'invalid_gate', 'Circle threshold must be 1–5');
  assert(Number.isSafeInteger(body.min_wait_s ?? 300) && (body.min_wait_s ?? 300) >= 0 && (body.min_wait_s ?? 300) <= DAY_SECONDS, 'invalid_gate', 'Circle minimum wait must be 0–86400 seconds');
  return { n: body.n ?? 1, min_wait_s: body.min_wait_s ?? 300 };
}

export function visibleCircle(gate, owner = true) {
  return {
    id: gate.id, policy_version: gate.policy_version ?? 1, pending_change: gate.pending_change ?? null, pending_notice: gate.pending_notice ?? null, last_change: gate.last_change ?? null, label: gate.label, state: gate.state, n: gate.n, min_wait_s: gate.min_wait_s,
    created_at: gate.created_at, ...(gate.activated_at ? { activated_at: gate.activated_at } : {}),
    ...(owner ? { members: gate.members.map(m => ({ account: m.account, label: m.label, joined_at: m.joined_at, approve_after: m.approve_after, approval_announced: m.approval_announced !== false, sharing: m.sharing, receiving: m.receiving !== false })),
      invitations: (gate.invitations || []).map(i => ({ id: i.id, account: i.account, label: i.label, expires_at: i.expires_at })) } : {}),
  };
}

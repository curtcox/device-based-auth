/** Aggregate policy only. A snapshot never approves an action or discloses a private roster. */
import { assert } from '../utils/errors.js';
import { circleChangeKey, projectDueCircleChange } from './circle-policy.js';
import { kindOf } from './circle-people.js';
import { CIRCLE_LIMITS, circleSettings, mayApprove } from './circle-gates.js';

const changeSummary = row => row ? { id: row.id, status: row.status, weakening: row.weakening,
  requested_at: row.requested_at, announced_at: row.announced_at ?? null, effective_at: row.effective_at ?? null,
  delivery_failed: row.delivery_failed === true } : null;

export async function circlePolicySnapshot(tx, id, now) {
  assert(typeof id === 'string' && /^gate_[A-Za-z0-9]{8,64}$/.test(id), 'invalid_circle', 'Choose a circle gate id');
  const account = (await tx.get('profile')).account;
  const saved = await tx.get(`gate:${id}`);
  assert(saved?.kind === 'circle', 'not_found', 'Circle not found', 404);
  const changes = new Map();
  for (const ref of new Set([saved.pending_change, saved.pending_notice].filter(Boolean))) {
    const row = await tx.get(circleChangeKey(ref));
    assert(row?.id === ref && row.gate === id, 'circle_policy_unavailable', 'Referenced circle change is unavailable', 409);
    changes.set(ref, row);
  }
  const pending = changes.get(saved.pending_change);
  if (pending) {
    assert(['announcing', 'waiting'].includes(pending.status) && pending.version === (saved.policy_version ?? 1), 'circle_policy_unavailable', 'Circle change state is inconsistent', 409);
    if (pending.status === 'waiting') assert(Number.isSafeInteger(pending.effective_at) &&
      (!pending.weakening || Number.isSafeInteger(pending.announced_at) && pending.effective_at >= pending.announced_at + CIRCLE_LIMITS.weakeningMs),
    'circle_policy_unavailable', 'Circle change deadline is unavailable', 409);
  }
  // Use the same effective-policy projection as authorization, without committing,
  // delivering notices, changing sign-in bindings or touching any gate request.
  const { gate, row } = projectDueCircleChange(saved, pending, now);
  if (row) changes.set(row.id, row);
  const members = [...new Map(gate.members.filter(m => m.account !== account).map(m => [m.account, m])).values()];
  const approving = members.filter(m => m.approval_announced !== false && m.approve_after <= now);
  const receiving = m => m.sharing && m.receiving !== false;
  return { version: 1, account, checked_at: now, gate: { id, kind: 'circle', state: gate.state,
    policy_version: gate.policy_version ?? 1, ...circleSettings(gate),
    member_count: members.length, approval_authority_count: approving.length,
    receiving_approver_count: members.filter(m => mayApprove(m, now)).length,
    receiving_person_count: members.filter(m => mayApprove(m, now) && kindOf(m) === 'person').length,
    // Where refusals are votes, nobody holds a veto.
    receiving_veto_count: circleSettings(gate).on_deny === 'veto' ? members.filter(receiving).length : 0 },
  pending_change: changeSummary(changes.get(gate.pending_change)), pending_notice: changeSummary(changes.get(gate.pending_notice)) };
}

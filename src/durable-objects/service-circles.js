/** Service-owned attachments to a person's circle. No service can edit the private roster. */
import { assert } from '../utils/errors.js';
import { circlePolicySnapshot } from './circle-policy-snapshot.js';
import { applyDueCircleChange, circleChangeKey } from './circle-policy.js';
import { hasChosenMembers } from './circle-people.js';
import { DAY } from '../utils/time.js';

export const serviceCircleKey = binding => `service-circle:${binding}`;
/** Bind consent names the exact service account and attachment, not just the circle. */
export const serviceCircleResource = value => `service-circle:${value.binding}:${value.gate}:${value.service_account}`;
export const visibleServiceCircle = row => ({ id: row.id, gate: row.gate, audience: row.audience,
  service_account: row.service_account, state: row.state, created_at: row.created_at, released_at: row.released_at ?? null });
export function validateServiceCircle(value, action, resource) {
  if (value === undefined) return;
  assert(value && Object.keys(value).sort().join(',') === 'binding,gate,mode,service_account' &&
    /^gate_[A-Za-z0-9]{8,64}$/.test(value.gate) && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(value.binding) &&
    typeof value.service_account === 'string' && /^[A-Za-z0-9:_-]{1,128}$/.test(value.service_account) &&
    ['bind', 'enforce'].includes(value.mode), 'invalid_circle_binding', 'Send an exact service circle binding');
  if (value.mode === 'bind') assert(action === 'hashbin:circle:manage' && resource === serviceCircleResource(value),
    'invalid_circle_binding', 'Binding needs the exact service-account management permission');
}

/** Can this circle protect a service account: is it on, with two others who must approve, a wait, and enough who can? */
function protects(g) {
  // The owner's own vote, where it counts, is no protection against the owner's own devices.
  const owner = g.owner_votes ? 1 : 0;
  const others = g.n - owner;
  return g.state === 'active' && others >= 2 && g.min_wait_s >= 15 && g.approval_authority_count >= others &&
    g.receiving_approver_count >= others && g.receiving_person_count + owner >= g.min_people;
}

/** Called inside the same account transaction as action authorization. */
export async function prepareServiceCircle(tx, requirement, audience, now) {
  assert(audience === 'hashbin.org', 'invalid_circle_binding', 'This binding is for HashBin');
  const { binding, gate, service_account, mode } = requirement;
  const currentGate = await applyDueCircleChange(tx, await tx.get(`gate:${gate}`), now);
  const saved = await tx.get(serviceCircleKey(binding));
  if (saved) assert(saved.gate === gate && saved.audience === audience && saved.service_account === service_account && saved.state === 'active' && currentGate?.state !== 'deleted',
    'circle_binding_unavailable', 'Service circle binding is no longer active', 409);
  else {
    assert(mode === 'bind', 'circle_binding_unavailable', 'Service circle binding is unavailable', 409);
    const history = await tx.list({ prefix: 'service-circle:', limit: 33 });
    assert(history.size < 32, 'circle_binding_limit', 'Service circle history is full', 409);
    for (const row of history.values()) if (row.audience === audience && row.service_account === service_account && row.state === 'active') {
      const previousGate = await tx.get(`gate:${row.gate}`);
      assert(previousGate?.state === 'deleted' && Number.isSafeInteger(previousGate.deleted_at), 'circle_binding_exists', 'This service account already has an active binding', 409);
    }
  }
  const policy = await circlePolicySnapshot(tx, gate, now), g = policy.gate;
  assert(protects(g), 'circle_binding_unavailable', 'The circle cannot meet this protection', 409);
  if (mode === 'bind') assert(!policy.pending_change && !policy.pending_notice, 'circle_binding_unavailable', 'Finish the pending circle change first', 409);
  return { row: saved || { id: binding, gate, audience, service_account, state: 'active', created_at: now }, policy, create: !saved };
}

/** When a pending circle change releases a service binding; refuses a change with no sound schedule. */
function releaseTiming(pending) {
  assert(pending.weakening === true && ['announcing', 'waiting'].includes(pending.status), 'circle_binding_unavailable', 'Release timing is unavailable', 409);
  if (pending.status === 'waiting') assert(Number.isSafeInteger(pending.announced_at) && Number.isSafeInteger(pending.effective_at) &&
    pending.effective_at >= pending.announced_at + DAY, 'circle_binding_unavailable', 'Release timing is unavailable', 409);
  return { id: pending.id, kind: pending.change.delete ? 'delete-circle' : 'detach-service', status: pending.status,
    requested_at: pending.requested_at, announced_at: pending.announced_at ?? null, effective_at: pending.effective_at ?? null,
    delivery_failed: pending.delivery_failed === true };
}

export class AccountServiceCircles {
  async op_service_circle_status({ binding, audience }, now) {
    return this.tx(async tx => {
      let row = await tx.get(serviceCircleKey(binding));
      assert(row?.audience === audience, 'not_found', 'Service binding not found', 404);
      await applyDueCircleChange(tx, await tx.get(`gate:${row.gate}`), now);
      row = await tx.get(serviceCircleKey(binding));
      const gate = await tx.get(`gate:${row.gate}`);
      if (gate?.state === 'deleted' && Number.isSafeInteger(gate.deleted_at)) row = { ...row, state: 'released', released_at: row.released_at ?? gate.deleted_at };
      const pending = gate?.pending_change ? await tx.get(circleChangeKey(gate.pending_change)) : null;
      const releases = row.state === 'active' && pending && (pending.change?.detach_service?.id === row.id || pending.change?.delete === true);
      const release = releases ? releaseTiming(pending) : null;
      return { account: (await tx.get('profile')).account, binding: visibleServiceCircle(row), checked_at: now, release };
    });
  }
  async op_service_circle_list({ id }, now) {
    return this.tx(async tx => {
      await applyDueCircleChange(tx, await tx.get(`gate:${id}`), now);
      const gate = await tx.get(`gate:${id}`);
      assert(hasChosenMembers(gate), 'not_found', 'Circle not found', 404);
      const rows = [...(await tx.list({ prefix: 'service-circle:', limit: 32 })).values()];
      return { bindings: rows.filter(row => row.gate === id).map(row => visibleServiceCircle(gate.state === 'deleted' && Number.isSafeInteger(gate.deleted_at)
        ? { ...row, state: 'released', released_at: row.released_at ?? gate.deleted_at } : row)) };
    });
  }
}

import { assert } from '../utils/errors.js';
import { CIRCLE_LIMITS, circleSettings, cleanCircleSettings, isCircleSetting, settingsEffect } from './circle-gates.js';
import { canMeet, hasChosenMembers } from './circle-people.js';
import { MINUTE } from '../utils/time.js';

export const circleChangeKey = id => `circle-change:${id}`;
export const circleNoticeKey = (owner, id) => `circle-notice:${owner}:${id}`;
export const NOTICE_ATTEMPTS = 3;
export const NOTICE_RETRY_MS = MINUTE;
export const circleRecipients = gate => gate.members.filter(m => m.sharing && m.receiving !== false).map(m => m.account);
export const visibleCircleChange = (row, recipient = false) => ({ id: row.id, gate: row.gate, version: row.version, change: recipient ? { ...circleSettings(row.change), removed_members: row.change.remove_members.length, added_approvers: row.change.enable_members.length, delete: row.change.delete, ...(row.change.detach_service ? { detach_service: row.change.detach_service } : {}) } : row.change,
  status: row.status, requested_at: row.requested_at, announced_at: row.announced_at ?? null,
  effective_at: row.effective_at ?? null, applied_at: row.applied_at ?? null,
  delivery: { reached: row.targets.filter(t => t.state === 'stored').length, stopped: row.targets.filter(t => t.state === 'stopped').length,
    waiting: row.targets.filter(t => t.state === 'pending').length, attempts: row.attempts, failed: row.delivery_failed === true } });

const CHANGE_FIELDS = ['version', 'max_cost_microdollars', 'remove_members', 'enable_members', 'delete', 'detach_service'];
const SERVICE_ID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/;
const isMemberList = list => Array.isArray(list) && list.length <= CIRCLE_LIMITS.members && list.every(a => typeof a === 'string') && new Set(list).size === list.length;

/** The members the change removes and the ones it gives approval authority: current, and separate. */
function changedMembers(body, gate) {
  for (const key of ['remove_members', 'enable_members']) assert(body[key] === undefined || isMemberList(body[key]), 'invalid_change', `${key} must list distinct members`);
  const { remove_members: remove = [], enable_members: enable = [] } = body;
  assert([...remove, ...enable].every(a => gate.members.some(m => m.account === a)) && !remove.some(a => enable.includes(a)), 'invalid_change', 'Choose current, separate circle members');
  assert(enable.every(a => gate.members.find(m => m.account === a).approval_announced === false), 'invalid_change', 'These members already have approval authority');
  return { remove, enable };
}

/** What a change does to the circle's protection, apart from detaching a service. */
function changeEffect(change, gate) {
  const settings = settingsEffect(gate, change);
  const members = change.remove_members.length > 0 || change.enable_members.length > 0;
  return {
    changes: change.delete || settings.weakens || settings.strengthens || members,
    weakens: change.delete || settings.weakens || members,
    strengthens: settings.strengthens
  };
}

/** Whether the members who may approve once the change applies can still meet its rule. */
function thresholdHolds(change, gate, signsIn) {
  const approving = gate.members.filter(m => !change.remove_members.includes(m.account) && (m.approval_announced !== false || change.enable_members.includes(m.account)));
  return canMeet(change, approving, signsIn);
}

/**
 * Only explicit, versioned edits can change active approval authority.
 * @param {{ signsIn?: boolean }} [use] whether the account's sign-in settings name this circle
 */
export function cleanCircleChange(body, gate, { signsIn = false } = {}) {
  assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_change', 'Send a circle change');
  assert(Object.keys(body).every(k => CHANGE_FIELDS.includes(k) || isCircleSetting(k)), 'invalid_change', 'Unknown circle change field');
  const settings = cleanCircleSettings(body, gate, 'invalid_change', gate.kind);
  const { remove, enable } = changedMembers(body, gate);
  assert(body.delete === undefined || typeof body.delete === 'boolean', 'invalid_change', 'delete must be true or false');
  const change = { ...settings, remove_members: remove, enable_members: enable, delete: body.delete === true };
  const effect = changeEffect(change, gate);
  if (body.detach_service !== undefined) {
    assert(typeof body.detach_service === 'string' && SERVICE_ID.test(body.detach_service) && !effect.changes, 'invalid_change', 'Detach one service separately from other circle changes');
    change.detach_service = body.detach_service;
  }
  assert(change.delete || thresholdHolds(change, gate, signsIn), 'circle_not_ready', signsIn && thresholdHolds(change, gate) ? 'Your sign-in gates name this circle, and there your own vote does not count: the other members must meet this rule alone' : 'The remaining approving members cannot meet this rule', 409);
  assert(change.detach_service || effect.changes, 'unchanged', 'No circle change requested', 409);
  const weakening = !!change.detach_service || effect.weakens;
  assert(!weakening || !effect.strengthens, 'mixed_change', 'Apply increases in protection before proposing a delayed weakening');
  return { change, weakening };
}

/** Pure effective-policy projection, shared by authorization and aggregate snapshots. */
export function projectDueCircleChange(gate, row, now) {
  if (!hasChosenMembers(gate) || !gate.pending_change || !row || row.status !== 'waiting' || row.effective_at > now) return { gate, row };
  assert(row.version === (gate.policy_version ?? 1), 'circle_version_conflict', 'Circle changed while a policy change was pending', 409);
  const c = row.change;
  gate = { ...gate, ...circleSettings(c, gate),
    members: gate.members.filter(m => !c.remove_members.includes(m.account)).map(m => c.enable_members.includes(m.account) ? { ...m, approval_announced: true, approve_after: row.effective_at } : m) };
  if (c.delete) { gate.state = 'deleted'; gate.deleted_at = row.effective_at; gate.invitations = []; gate.members = []; }
  gate.policy_version = (gate.policy_version ?? 1) + 1;
  gate.last_change = row.id; delete gate.pending_change;
  return { gate, row: { ...row, status: 'applied', applied_at: now } };
}

/**
 * Sign-in gate settings without a deleted circle: removing it after its announced day also removes
 * its own sign-in bindings. Other factors in an OR entry, and every unrelated entry, remain required.
 */
function withoutGate(settings, id) {
  const kept = entries => (entries || []).map(e => ({ ...e, any: e.any.filter(other => other !== id) })).filter(e => e.any.length);
  const drop = (lists, names) => {
    const next = { ...lists };
    for (const name of names) { next[name] = kept(lists[name]); if (!next[name].length) delete next[name]; }
    return next;
  };
  const next = drop(settings, ['default', 'dashboard'].filter(name => settings[name]));
  return settings.audiences ? { ...next, audiences: drop(settings.audiences, Object.keys(settings.audiences)) } : next;
}

/** Also used on authorization reads: a late alarm never leaves an obsolete policy in force. */
export async function applyDueCircleChange(tx, gate, now) {
  if (!hasChosenMembers(gate) || !gate.pending_change) return gate;
  const prior = await tx.get(circleChangeKey(gate.pending_change));
  const projected = projectDueCircleChange(gate, prior, now);
  if (projected.gate === gate) return gate;
  gate = projected.gate;
  const row = projected.row;
  if (row.change.detach_service) {
    const key = `service-circle:${row.change.detach_service.id}`;
    const binding = await tx.get(key);
    assert(binding?.gate === gate.id && binding.state === 'active', 'circle_binding_unavailable', 'Service binding is unavailable', 409);
    await tx.put(key, { ...binding, state: 'released', released_at: row.effective_at });
  }
  if (row.change.delete) {
    const settings = await tx.get('signin_gates');
    if (settings) await tx.put('signin_gates', withoutGate(settings, gate.id));
  }
  await tx.put(`gate:${gate.id}`, gate); await tx.put(circleChangeKey(row.id), row);
  return gate;
}

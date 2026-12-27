/** B19: person-owned circles, with consented approvers on their own DBA accounts.
 * On everywhere since the owner's 2026-12-17 decision; the `circles` flag turns it off.
 */
import { assert } from '../utils/errors.js';
import { kindOf } from './circle-people.js';
import { flagEnabled } from '../providers/registry.js';
import { DAY, DAY_SECONDS } from '../utils/time.js';

export const CIRCLE_LIMITS = Object.freeze({ circles: 8, members: 25, invitations: 25, threshold: 5, invitationMs: 2 * DAY, weakeningMs: DAY });
export const circleConsentKey = (owner, gate) => `circle-consent:${owner}:${gate}`;
export const circleGatesAvailable = env => flagEnabled(env, 'circles');
/** Identity gates are circles in all but the question, so they need both flags. */
export const identityGatesAvailable = env => circleGatesAvailable(env) && flagEnabled(env, 'identity_gates');

const isWhole = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;

/**
 * What an owner may set on a circle: the value when none is given, which values are allowed, and
 * whether going from one to another weakens the circle, so that it is announced and waits. A row
 * from before a setting existed has its `initial` value.
 */
const CIRCLE_SETTINGS = Object.freeze({
  n: { initial: 1, allows: v => isWhole(v, 1, CIRCLE_LIMITS.threshold), says: `Circle threshold must be 1–${CIRCLE_LIMITS.threshold}`, weakens: (from, to) => to < from },
  min_wait_s: { initial: 300, allows: v => isWhole(v, 0, DAY_SECONDS), says: `Circle minimum wait must be 0–${DAY_SECONDS} seconds`, weakens: (from, to) => to < from },
  on_deny: { initial: 'veto', allows: v => v === 'veto' || v === 'vote', says: 'on_deny must be "veto" (one refusal is enough) or "vote" (a refusal is one vote)', weakens: (_from, to) => to === 'vote' },
  owner_votes: { initial: false, allows: v => typeof v === 'boolean', says: 'owner_votes must be true or false', weakens: (_from, to) => to === true },
  min_people: { initial: 0, allows: v => isWhole(v, 0, CIRCLE_LIMITS.threshold), says: `min_people must be 0–${CIRCLE_LIMITS.threshold}`, weakens: (from, to) => to < from }
});

/** What an identity gate cannot choose: any "no" stops the request at once, and the owner cannot say who the owner is. */
const IDENTITY_FIXED = Object.freeze({ min_wait_s: 0, on_deny: 'veto', owner_votes: false });

export const isCircleSetting = name => Object.hasOwn(CIRCLE_SETTINGS, name);

/** The settings of a circle or of a change to one: `source`'s own, else `before`'s, else the initial ones. */
export const circleSettings = (source, before = {}) => Object.fromEntries(Object.entries(CIRCLE_SETTINGS).map(([name, { initial }]) => [name, source[name] ?? before[name] ?? initial]));

/** The settings a request asks for, on top of those in force; refuses a value that is not allowed with `code`. */
export function cleanCircleSettings(body, before, code, kind = 'circle') {
  if (kind === 'identity') for (const [name, value] of Object.entries(IDENTITY_FIXED)) assert(body[name] === undefined || body[name] === value, code, `An identity gate has no ${name} to set: one refusal always stops a request, and your own word does not count`);
  const settings = circleSettings(body, before);
  for (const [name, { allows, says }] of Object.entries(CIRCLE_SETTINGS)) assert(allows(settings[name]), code, says);
  assert(!settings.owner_votes || settings.n >= 2, code, 'With owner_votes at least 2 must approve, so that someone else always does');
  assert(settings.min_people <= settings.n, code, 'min_people cannot be more than n, the number who must approve');
  return settings;
}

/** Whether going from the settings `before` to `after` makes a circle weaker, stronger, both or neither. */
export function settingsEffect(before, after) {
  const from = circleSettings(before);
  const changed = Object.keys(CIRCLE_SETTINGS).filter(name => from[name] !== after[name]);
  const weaker = changed.filter(name => CIRCLE_SETTINGS[name].weakens(from[name], after[name]));
  return { weakens: weaker.length > 0, strengthens: weaker.length < changed.length };
}

/** Whether a circle's member may approve now: their role has come into force, and both sides still share. */
export const mayApprove = (member, now) => member.sharing && member.receiving !== false && member.approval_announced !== false && member.approve_after <= now;

export function cleanCircleInput(body, env) {
  assert(circleGatesAvailable(env), 'gate_kind_not_available', 'Circle gates are not available on this server', 400);
  return cleanCircleSettings(body, {}, 'invalid_gate');
}

/** An identity gate asks for people unless its owner lets software agents confirm. */
export function cleanIdentityInput(body, env) {
  assert(identityGatesAvailable(env), 'gate_kind_not_available', 'Identity gates are not available on this server', 400);
  return cleanCircleSettings(body, { ...IDENTITY_FIXED, min_people: body.n ?? 1 }, 'invalid_gate', 'identity');
}

/** How long a removed circle is kept, as long as the notices of its removal, which read its outcome. */
const REMOVED_KEPT_MS = 30 * DAY;

/**
 * The fields of a new circle, which starts empty and off. Removed circles do not count toward the
 * limit; those whose notices are gone go here, except one that a service attachment still names
 * (it is how the service learns that it was released).
 */
export async function newCircle(tx, input, existing, now) {
  const circles = existing.filter(g => g.kind === input.kind);
  assert(circles.filter(g => g.state !== 'deleted').length < CIRCLE_LIMITS.circles, 'circle_limit', `An account can have at most ${CIRCLE_LIMITS.circles} ${input.kind === 'identity' ? 'identity gates' : 'circles'}`, 409);
  const old = circles.filter(g => g.state === 'deleted' && g.deleted_at <= now - REMOVED_KEPT_MS);
  if (old.length) {
    const attached = new Set([...(await tx.list({ prefix: 'service-circle:' })).values()].map(row => row.gate));
    for (const gate of old) if (!attached.has(gate.id)) await tx.delete(`gate:${gate.id}`);
  }
  return { ...circleSettings(input), state: 'pending', members: [], invitations: [], exclude_owner: true };
}

export function visibleCircle(gate, owner = true) {
  return {
    id: gate.id, kind: gate.kind, policy_version: gate.policy_version ?? 1, pending_change: gate.pending_change ?? null, pending_notice: gate.pending_notice ?? null, last_change: gate.last_change ?? null, label: gate.label, state: gate.state, ...circleSettings(gate),
    created_at: gate.created_at, ...(gate.activated_at ? { activated_at: gate.activated_at } : {}),
    ...(owner ? { members: gate.members.map(m => ({ account: m.account, label: m.label, as: kindOf(m), stated: m.stated ?? {}, joined_at: m.joined_at, approve_after: m.approve_after, approval_announced: m.approval_announced !== false, sharing: m.sharing, receiving: m.receiving !== false })),
      invitations: (gate.invitations || []).map(i => ({ id: i.id, account: i.account, label: i.label, as: i.as ?? null, expires_at: i.expires_at })) } : {}),
  };
}

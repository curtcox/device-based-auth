import { assert, errorResponse } from '../utils/errors.js';

/** Bounds per organisation (todo/group_gate.md §3). */
export const ROSTER_LIMITS = Object.freeze({ identities: 10000, groups: 1000, groupsPerIdentity: 200, listed: 1000 });
const memberKey = (group, identity) => `m:${group}|${identity}`;

const isLive = (row, now) => Boolean(row && row.expires_at > now);

/** Take one from a stored count, forgetting it at zero; returns what is left. */
async function countDown(tx, key) {
  const left = Math.max(0, ((await tx.get(key)) ?? 1) - 1);
  if (left) await tx.put(key, left); else await tx.delete(key);
  return left;
}

/** Delete one fact's row and what counted it; returns whether it was the identity's last. */
async function removeRow(tx, group, identity, groups) {
  await tx.delete(memberKey(group, identity));
  if (!await countDown(tx, `g:${group}`)) await countDown(tx, 'groups');
  const rest = groups.filter(g => g !== group);
  if (rest.length) { await tx.put(`i:${identity}`, rest); return false; }
  await tx.delete(`i:${identity}`);
  await countDown(tx, 'identities');
  return true;
}

/** Count a new fact's group and identity, refusing past the roster's bounds. */
async function countRow(tx, group, identity, groups) {
  assert(groups.length < ROSTER_LIMITS.groupsPerIdentity, 'roster_full', 'This identity is in too many groups of this organisation', 409);
  const identities = groups.length ? null : (await tx.get('identities')) ?? 0;
  assert(identities === null || identities < ROSTER_LIMITS.identities, 'roster_full', `An organisation roster holds at most ${ROSTER_LIMITS.identities} identities`, 409);
  const count = (await tx.get(`g:${group}`)) ?? 0;
  const known = count ? null : (await tx.get('groups')) ?? 0;
  assert(known === null || known < ROSTER_LIMITS.groups, 'roster_full', `An organisation roster holds at most ${ROSTER_LIMITS.groups} groups`, 409);
  await tx.put(`g:${group}`, count + 1);
  if (known !== null) await tx.put('groups', known + 1);
  await tx.put(`i:${identity}`, [...groups, group]);
  if (identities !== null) await tx.put('identities', identities + 1);
}

/**
 * Record one fact { group ("" for the organisation), identity (its registry key), member, role?,
 * ttl_s, source }. A non-member's row is deleted. Returns { was, is, first, last }: whether the
 * identity was and is a live member of that group, and whether this was its first or last row
 * in the organisation (the caller keeps the registry's identity → rosters index).
 */
async function setFact(tx, { group = '', identity, member, role, ttl_s: ttl, source }, now) {
  const key = memberKey(group, identity);
  const previous = await tx.get(key);
  const was = isLive(previous, now);
  const groups = (await tx.get(`i:${identity}`)) ?? [];
  if (!member) return { was, is: false, first: false, last: previous ? await removeRow(tx, group, identity, groups) : false };
  if (!previous) await countRow(tx, group, identity, groups);
  await tx.put(key, { ...(role ? { role } : {}), as_of: now, expires_at: now + ttl * 1000, source });
  return { was, is: true, first: !previous && !groups.length, last: false };
}

/** Every live fact about one identity (to seed a newly linked account). */
async function identityFacts(tx, { identity }, now) {
  const facts = [];
  for (const group of (await tx.get(`i:${identity}`)) ?? []) { const row = await tx.get(memberKey(group, identity)); if (isLive(row, now)) facts.push({ group, ...row }); }
  return { facts };
}

/** Live members of one group, at most `listed` of them (G3's eligible approvers). */
async function groupMembers(tx, { group = '' }, now) {
  const prefix = `m:${group}|`;
  const live = [...await tx.list({ prefix, limit: ROSTER_LIMITS.listed * 2 })].filter(([, row]) => isLive(row, now)).slice(0, ROSTER_LIMITS.listed);
  return { members: live.map(([k, row]) => ({ identity: k.slice(prefix.length), ...(row.role ? { role: row.role } : {}) })), count: (await tx.get(`g:${group}`)) ?? 0 };
}

const OPERATIONS = {
  'roster-set': setFact,
  'roster-identity': identityFacts,
  'roster-member': async (tx, { group = '', identity }, now) => {
    const row = await tx.get(memberKey(group, identity));
    return isLive(row, now) ? { member: true, ...row } : { member: false };
  },
  // How many identities the roster knows, and rows of one group (for group gates).
  'roster-counts': async (tx, { group = '' }) => ({ identities: (await tx.get('identities')) ?? 0, members: (await tx.get(`g:${group}`)) ?? 0 }),
  'roster-members': groupMembers
};

/**
 * One vendor organisation's roster (task B17 VX7, todo/group_gate.md §3), named
 * `<provider>|<org>` (a GitHub organisation, an Entra tenant, a Google Workspace customer): which
 * linked-or-not vendor identities are live members of the organisation (group "") and of each of
 * its groups, as the vendor adapters report it. It is where membership facts land; the service in
 * src/services/rosters.js then writes the per-account membership records of linked members.
 * Never listed to anyone outside DBA.
 *
 * Rows: `m:<group>|<identity key>` → { role?, as_of, expires_at, source }; `g:<group>` → live-or-
 * expired row count; `i:<identity key>` → the groups holding a row for it.
 */
export class RosterDO {
  constructor(ctx, env) { this.storage = ctx.storage; this.env = env; }

  async fetch(request) {
    try {
      const args = await request.json(); const now = args.now ?? Date.now();
      assert(Object.hasOwn(OPERATIONS, args.op), 'unknown_operation', 'Unknown roster operation', 500);
      return Response.json(await this.storage.transaction(tx => OPERATIONS[args.op](tx, args, now)));
    } catch (error) { return errorResponse(error); }
  }
}

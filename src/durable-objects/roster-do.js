import { assert, errorResponse } from '../utils/errors.js';

/** Bounds per organisation (todo/group_gate.md §3). */
export const ROSTER_LIMITS = Object.freeze({ identities: 10000, groups: 1000, groupsPerIdentity: 200, listed: 1000 });
const memberKey = (group, identity) => `m:${group}|${identity}`;

/**
 * One vendor organisation's roster (STATUS B17 VX7, todo/group_gate.md §3), named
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
      return Response.json(await this.storage.transaction(async tx => {
        switch (args.op) {
          case 'roster-set': return this.set(tx, args, now);
          case 'roster-identity': {
            // Every live fact about one identity (to seed a newly linked account).
            const groups = (await tx.get(`i:${args.identity}`)) ?? [];
            const facts = [];
            for (const group of groups) { const row = await tx.get(memberKey(group, args.identity)); if (row && row.expires_at > now) facts.push({ group, ...row }); }
            return { facts };
          }
          case 'roster-member': {
            const row = await tx.get(memberKey(args.group ?? '', args.identity));
            return row && row.expires_at > now ? { member: true, ...row } : { member: false };
          }
          case 'roster-counts':
            // How many identities the roster knows, and rows of one group (for group gates).
            return { identities: (await tx.get('identities')) ?? 0, members: (await tx.get(`g:${args.group ?? ''}`)) ?? 0 };
          case 'roster-members': {
            // Live members of one group, at most `listed` of them (G3's eligible approvers).
            const prefix = `m:${args.group ?? ''}|`;
            const rows = await tx.list({ prefix, limit: ROSTER_LIMITS.listed * 2 });
            const members = [];
            for (const [k, row] of rows) if (row.expires_at > now && members.length < ROSTER_LIMITS.listed) members.push({ identity: k.slice(prefix.length), ...(row.role ? { role: row.role } : {}) });
            return { members, count: (await tx.get(`g:${args.group ?? ''}`)) ?? 0 };
          }
          default: assert(false, 'unknown_operation', 'Unknown roster operation', 500);
        }
      }));
    } catch (error) { return errorResponse(error); }
  }

  /**
   * Record one fact { group ("" for the organisation), identity (its registry key), member, role?,
   * ttl_s, source }. A non-member's row is deleted. Returns { was, is, first, last }: whether the
   * identity was and is a live member of that group, and whether this was its first or last row
   * in the organisation (the caller keeps the registry's identity → rosters index).
   */
  async set(tx, { group = '', identity, member, role, ttl_s: ttl, source }, now) {
    const key = memberKey(group, identity);
    const previous = await tx.get(key);
    const was = Boolean(previous && previous.expires_at > now);
    const groups = (await tx.get(`i:${identity}`)) ?? [];
    if (!member) {
      if (previous) {
        await tx.delete(key);
        const left = Math.max(0, ((await tx.get(`g:${group}`)) ?? 1) - 1);
        if (left) await tx.put(`g:${group}`, left);
        else { await tx.delete(`g:${group}`); await tx.put('groups', Math.max(0, ((await tx.get('groups')) ?? 1) - 1)); }
        const rest = groups.filter(g => g !== group);
        if (rest.length) await tx.put(`i:${identity}`, rest);
        else { await tx.delete(`i:${identity}`); await tx.put('identities', Math.max(0, ((await tx.get('identities')) ?? 1) - 1)); }
        return { was, is: false, first: false, last: !rest.length };
      }
      return { was, is: false, first: false, last: false };
    }
    if (!previous) {
      assert(groups.length < ROSTER_LIMITS.groupsPerIdentity, 'roster_full', 'This identity is in too many groups of this organisation', 409);
      if (!groups.length) assert(((await tx.get('identities')) ?? 0) < ROSTER_LIMITS.identities, 'roster_full', `An organisation roster holds at most ${ROSTER_LIMITS.identities} identities`, 409);
      const count = (await tx.get(`g:${group}`)) ?? 0;
      if (!count) assert(((await tx.get('groups')) ?? 0) < ROSTER_LIMITS.groups, 'roster_full', `An organisation roster holds at most ${ROSTER_LIMITS.groups} groups`, 409);
      await tx.put(`g:${group}`, count + 1);
      if (!count) await tx.put('groups', ((await tx.get('groups')) ?? 0) + 1);
      await tx.put(`i:${identity}`, [...groups, group]);
      if (!groups.length) await tx.put('identities', ((await tx.get('identities')) ?? 0) + 1);
    }
    await tx.put(key, { ...(role ? { role } : {}), as_of: now, expires_at: now + ttl * 1000, source });
    return { was, is: true, first: !previous && !groups.length, last: false };
  }
}

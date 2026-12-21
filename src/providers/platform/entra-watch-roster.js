/**
 * Operator-app Microsoft Graph change-notification membership & offboarding adapter
 * (task B15 MS3 §12.2–§12.3, B17 VX7).
 *
 * Processes Graph notifications on `groups/<guid>/members` and `users/<guid>` from `watch-sync.js`,
 * writing facts into `RosterDO` (`entra|<tenant_id>`) via `recordMembership()` so group removal,
 * user disablement (`accountEnabled: false`), or deletion revokes dependent `require.entra`
 * credentials immediately instead of waiting for the daily `entra_directory` sync.
 */
import { rpc } from '../../utils/rpc.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { recordMembership, rosterName } from '../../services/rosters.js';
import { DAY_SECONDS } from '../../utils/time.js';

const GRAPH = 'https://graph.microsoft.com/v1.0/';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FACT_TTL_S = 3 * DAY_SECONDS;
const MAX_PAGES = 3;
const SOURCE = 'entra.graph.watch';

async function graphListMembers(env, token, groupId) {
  const active = new Set();
  let url = `${GRAPH}groups/${encodeURIComponent(groupId)}/transitiveMembers/microsoft.graph.user?$select=id,accountEnabled,userType&$top=100`;
  let pages = 0;
  while (url && pages < MAX_PAGES) {
    if (!url.startsWith(GRAPH)) return { active, complete: false };
    const res = await vendorFetch(env)(url, {
      redirect: 'manual',
      signal: AbortSignal.timeout(10_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA }
    });
    if (res.status === 404) return { active, complete: true };
    if (!res.ok) return { active, complete: false };
    const page = await res.json().catch(() => ({}));
    for (const m of Array.isArray(page.value) ? page.value : []) {
      const oid = String(m?.id ?? '').toLowerCase();
      if (!GUID.test(oid)) continue;
      if (m.userType !== undefined && m.userType !== null && m.userType !== 'Member') continue;
      if (m.accountEnabled === false) continue;
      active.add(oid);
    }
    url = typeof page['@odata.nextLink'] === 'string' ? page['@odata.nextLink'] : null;
    pages++;
  }
  return { active, complete: !url };
}

/**
 * Writes membership facts for one tenant's users and counts what that changed:
 * `set(user, member, group)` records one fact (the tenant itself without a group).
 */
function factWriter(env, tenantId) {
  const revoked = new Set();
  let updated = 0;
  return {
    async set(subject, member, group) {
      const result = await recordMembership(
        env,
        { provider: 'microsoft', instance: tenantId, subject },
        { provider: 'entra', org: tenantId, ...(group === undefined ? {} : { group }), member, ttl_s: FACT_TTL_S, source: SOURCE }
      );
      updated++;
      for (const cid of result.revoked) revoked.add(cid);
    },
    counts: () => ({ updated, revoked_count: revoked.size })
  };
}

/** The GUID a watch's resource names, or null. */
function watchedId(watch, pattern) {
  const id = pattern.exec(watch.source.resource || '')?.[1].toLowerCase() ?? '';
  return GUID.test(id) ? id : null;
}

/** Users the roster holds as members of the group whom Graph no longer lists. */
async function departedMembers(env, tenantId, group, active) {
  const { members } = await rpc(env.ROSTERS, rosterName('entra', tenantId), 'roster-members', { group });
  const prefix = `microsoft|${tenantId}|`;
  return (members || []).map(row => String(row.identity || '')).filter(identity => identity.startsWith(prefix))
    .map(identity => identity.slice(prefix.length).toLowerCase()).filter(oid => GUID.test(oid) && !active.has(oid));
}

async function applyGroupWatch(env, token, tenantId, watch, item) {
  const groupId = watchedId(watch, /^groups\/([0-9a-f-]+)\/members$/i);
  if (!groupId) return null;
  const facts = factWriter(env, tenantId);
  const delta = item?.data?.members_delta;
  if (Array.isArray(delta) && delta.length > 0) {
    for (const entry of delta) {
      const oid = String(entry?.id ?? '').toLowerCase();
      if (GUID.test(oid)) await facts.set(oid, !entry.removed, groupId);
    }
  } else {
    // Thin notification without members@delta: read current transitive user members and reconcile.
    const { active, complete } = await graphListMembers(env, token, groupId);
    for (const oid of active) await facts.set(oid, true, groupId);
    if (complete) for (const oid of await departedMembers(env, tenantId, groupId, active)) await facts.set(oid, false, groupId);
  }
  return { tenant_id: tenantId, group_id: groupId, ...facts.counts() };
}

/** Offboards a deleted or disabled user across every group in the tenant. */
async function applyUserWatch(env, tenantId, watch, item) {
  const userId = watchedId(watch, /^users\/([0-9a-f-]+)$/i);
  if (!userId) return null;
  const facts = factWriter(env, tenantId);
  const user = item?.data?.item;
  const deleted = item?.vendor_event === 'deleted' || item?.data?.item_unavailable === 'microsoft_watch_gone';
  const offboarded = deleted || user?.account_enabled === false;
  if (offboarded) {
    const held = await rpc(env.ROSTERS, rosterName('entra', tenantId), 'roster-identity', { identity: `microsoft|${tenantId}|${userId}` });
    for (const group of new Set((held.facts || []).map(f => f.group).filter(Boolean))) await facts.set(userId, false, group);
    await facts.set(userId, false);
  } else if (user?.account_enabled === true && (!user.user_type || user.user_type === 'Member')) {
    await facts.set(userId, true);
  }
  return { tenant_id: tenantId, user_id: userId, offboarded, ...facts.counts() };
}

/**
 * Apply one Graph directory notification (`group` or `user` watch) to `RosterDO` and offboard
 * any removed, disabled, or deleted member immediately.
 */
export async function applyEntraWatchRoster(env, token, watch, item, install) {
  const tenantId = String(install?.target?.tenant_id || item?.data?.tenant_id || '').toLowerCase();
  if (!GUID.test(tenantId)) return null;
  if (watch?.source?.kind === 'group') return applyGroupWatch(env, token, tenantId, watch, item);
  if (watch?.source?.kind === 'user') return applyUserWatch(env, tenantId, watch, item);
  return null;
}

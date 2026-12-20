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
 * Apply one Graph directory notification (`group` or `user` watch) to `RosterDO` and offboard
 * any removed, disabled, or deleted member immediately.
 */
export async function applyEntraWatchRoster(env, token, watch, item, install) {
  const kind = watch?.source?.kind;
  if (kind !== 'group' && kind !== 'user') return null;

  const tenantId = String(install?.target?.tenant_id || item?.data?.tenant_id || '').toLowerCase();
  if (!GUID.test(tenantId)) return null;

  const revoked = new Set();
  let updated = 0;

  if (kind === 'group') {
    const m = /^groups\/([0-9a-f-]+)\/members$/i.exec(watch.source.resource || '');
    const groupId = m ? m[1].toLowerCase() : '';
    if (!GUID.test(groupId)) return null;

    const delta = Array.isArray(item?.data?.members_delta) ? item.data.members_delta : null;
    if (delta && delta.length > 0) {
      for (const entry of delta) {
        const oid = String(entry?.id ?? '').toLowerCase();
        if (!GUID.test(oid)) continue;
        const res = await recordMembership(
          env,
          { provider: 'microsoft', instance: tenantId, subject: oid },
          { provider: 'entra', org: tenantId, group: groupId, member: !entry.removed, ttl_s: FACT_TTL_S, source: SOURCE }
        );
        updated++;
        for (const cid of res.revoked) revoked.add(cid);
      }
      return { tenant_id: tenantId, group_id: groupId, updated, revoked_count: revoked.size };
    }

    // Thin notification without members@delta: read current transitive user members and reconcile.
    const { active, complete } = await graphListMembers(env, token, groupId);
    for (const oid of active) {
      const res = await recordMembership(
        env,
        { provider: 'microsoft', instance: tenantId, subject: oid },
        { provider: 'entra', org: tenantId, group: groupId, member: true, ttl_s: FACT_TTL_S, source: SOURCE }
      );
      updated++;
      for (const cid of res.revoked) revoked.add(cid);
    }
    if (complete) {
      const roster = rosterName('entra', tenantId);
      const { members } = await rpc(env.ROSTERS, roster, 'roster-members', { group: groupId });
      const prefix = `microsoft|${tenantId}|`;
      for (const row of members || []) {
        if (!String(row.identity || '').startsWith(prefix)) continue;
        const oid = row.identity.slice(prefix.length).toLowerCase();
        if (!GUID.test(oid) || active.has(oid)) continue;
        const res = await recordMembership(
          env,
          { provider: 'microsoft', instance: tenantId, subject: oid },
          { provider: 'entra', org: tenantId, group: groupId, member: false, ttl_s: FACT_TTL_S, source: SOURCE }
        );
        updated++;
        for (const cid of res.revoked) revoked.add(cid);
      }
    }
    return { tenant_id: tenantId, group_id: groupId, updated, revoked_count: revoked.size };
  }

  // kind === 'user': offboard across every group in the tenant if deleted or disabled (`accountEnabled === false`).
  const uMatch = /^users\/([0-9a-f-]+)$/i.exec(watch.source.resource || '');
  const userId = uMatch ? uMatch[1].toLowerCase() : '';
  if (!GUID.test(userId)) return null;

  const isDeleted = item?.vendor_event === 'deleted' || item?.data?.item_unavailable === 'microsoft_watch_gone';
  const isDisabled = item?.data?.item?.account_enabled === false;
  if (isDeleted || isDisabled) {
    const identityKey = `microsoft|${tenantId}|${userId}`;
    const roster = rosterName('entra', tenantId);
    const { facts } = await rpc(env.ROSTERS, roster, 'roster-identity', { identity: identityKey });
    const groups = new Set((facts || []).map(f => f.group).filter(Boolean));
    for (const group of groups) {
      const res = await recordMembership(
        env,
        { provider: 'microsoft', instance: tenantId, subject: userId },
        { provider: 'entra', org: tenantId, group, member: false, ttl_s: FACT_TTL_S, source: SOURCE }
      );
      updated++;
      for (const cid of res.revoked) revoked.add(cid);
    }
    const tenantRes = await recordMembership(
      env,
      { provider: 'microsoft', instance: tenantId, subject: userId },
      { provider: 'entra', org: tenantId, member: false, ttl_s: FACT_TTL_S, source: SOURCE }
    );
    updated++;
    for (const cid of tenantRes.revoked) revoked.add(cid);
    return { tenant_id: tenantId, user_id: userId, offboarded: true, updated, revoked_count: revoked.size };
  }

  if (item?.data?.item?.account_enabled === true && (!item.data.item.user_type || item.data.item.user_type === 'Member')) {
    await recordMembership(
      env,
      { provider: 'microsoft', instance: tenantId, subject: userId },
      { provider: 'entra', org: tenantId, member: true, ttl_s: FACT_TTL_S, source: SOURCE }
    );
    updated++;
  }
  return { tenant_id: tenantId, user_id: userId, offboarded: false, updated, revoked_count: revoked.size };
}

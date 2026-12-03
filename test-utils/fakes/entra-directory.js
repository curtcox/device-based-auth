/**
 * In-process fake of the Microsoft Graph calls the Entra group sync makes (STATUS B17 VX7 G6):
 * groups/{id} and groups/{id}/transitiveMembers/microsoft.graph.user (`$select`, `$top`, paged by
 * @odata.nextLink). It answers app-only tokens from the STS fake (`entra-token-N`); `refuse` makes
 * it answer 403 as Graph does for an app without GroupMember.Read.All.
 */
const HOST = 'graph.microsoft.com';

export function createFakeEntraDirectory() {
  const groups = new Map();
  const requests = [];
  const state = { refuse: false };
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

  return {
    requests, groups, state,
    addGroup(id, displayName) { groups.set(id, { id, displayName, members: new Map() }); return id; },
    deleteGroup(id) { groups.delete(id); },
    /** A user member; `accountEnabled` false for a disabled account, `userType` Guest for a guest. */
    addMember(groupId, { id, accountEnabled = true, userType = 'Member' }) { groups.get(groupId).members.set(id, { '@odata.type': '#microsoft.graph.user', id, accountEnabled, userType }); },
    removeMember(groupId, id) { groups.get(groupId).members.delete(id); },
    async fetcher(url, init = {}) {
      const u = new URL(String(url));
      if (u.hostname !== HOST || !u.pathname.startsWith('/v1.0/groups/')) return null;
      const auth = (init.headers?.Authorization || '').replace(/^Bearer /, '');
      requests.push({ path: u.pathname, search: u.search, auth });
      if (!/^entra-token-\d+$/.test(auth)) return json({ error: { code: 'InvalidAuthenticationToken', message: 'Access token is empty.' } }, 401);
      if (state.refuse) return json({ error: { code: 'Authorization_RequestDenied', message: 'Insufficient privileges to complete the operation.' } }, 403);
      const m = /^\/v1\.0\/groups\/([^/]+)(\/transitiveMembers\/microsoft\.graph\.user)?$/.exec(u.pathname);
      const group = m && groups.get(decodeURIComponent(m[1]));
      if (!group) return json({ error: { code: 'Request_ResourceNotFound', message: `Resource '${m?.[1]}' does not exist.` } }, 404);
      if (!m[2]) return json({ '@odata.context': 'https://graph.microsoft.com/v1.0/$metadata#groups/$entity', id: group.id, displayName: group.displayName });
      const all = [...group.members.values()];
      const top = Number(u.searchParams.get('$top') || 100);
      const skip = Number(u.searchParams.get('$skiptoken') || 0);
      const next = new URL(u); next.searchParams.set('$skiptoken', String(skip + top));
      return json({ value: all.slice(skip, skip + top), ...(skip + top < all.length ? { '@odata.nextLink': next.toString() } : {}) });
    }
  };
}

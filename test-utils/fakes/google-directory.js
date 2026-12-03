/**
 * In-process fake of the Admin SDK Directory API calls the Google Directory sync makes (STATUS
 * B17 VX7 G6): customers.get(my_customer), groups.get and members.list (`includeDerivedMembership`,
 * paged). It answers only delegated tokens from the STS fake (`google-delegated-token-N-<user>`)
 * for an admin it knows; anyone else gets 403, as Google does for a user without Groups Reader.
 */
const HOST = 'admin.googleapis.com';

export function createFakeDirectory({ customer = 'C01abc23d', admins = ['admin@example.com'] } = {}) {
  const groups = new Map();
  const requests = [];
  const admin = new Set(admins);
  const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  const find = key => [...groups.values()].find(g => g.id === key || g.email === key);

  return {
    requests, groups, admins: admin,
    addGroup(email, id) { groups.set(id, { id, email, members: new Map() }); return id; },
    deleteGroup(id) { groups.delete(id); },
    /** A user member; `status` SUSPENDED for a suspended account. */
    addMember(groupId, { id, email, status = 'ACTIVE', type = 'USER' }) { groups.get(groupId).members.set(id, { kind: 'admin#directory#member', id, email, role: 'MEMBER', type, status }); },
    removeMember(groupId, id) { groups.get(groupId).members.delete(id); },
    async fetcher(url, init = {}) {
      const u = new URL(String(url));
      if (u.hostname !== HOST) return null;
      const auth = (init.headers?.Authorization || '').replace(/^Bearer /, '');
      requests.push({ path: u.pathname, search: u.search, auth });
      const acting = /^google-delegated-token-\d+-(.+)$/.exec(auth)?.[1];
      if (!acting) return json({ error: { code: 401, message: 'Invalid Credentials' } }, 401);
      if (!admin.has(acting)) return json({ error: { code: 403, message: 'Not Authorized to access this resource/api' } }, 403);
      const path = u.pathname.replace(/^\/admin\/directory\/v1\//, '');
      if (path === 'customers/my_customer') return json({ kind: 'admin#directory#customer', id: customer, customerDomain: 'example.com' });
      const m = /^groups\/([^/]+)(\/members)?$/.exec(path);
      const group = m && find(decodeURIComponent(m[1]));
      if (!group) return json({ error: { code: 404, message: 'Resource Not Found: groupKey' } }, 404);
      if (!m[2]) return json({ kind: 'admin#directory#group', id: group.id, email: group.email, name: group.email.split('@')[0] });
      const all = [...group.members.values()];
      const max = Number(u.searchParams.get('maxResults') || 200);
      const offset = Number(u.searchParams.get('pageToken') || 0);
      const page = all.slice(offset, offset + max);
      return json({ kind: 'admin#directory#members', ...(page.length ? { members: page } : {}), ...(offset + max < all.length ? { nextPageToken: String(offset + max) } : {}) });
    }
  };
}

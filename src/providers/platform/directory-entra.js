/**
 * Entra membership adapter (STATUS B17 VX7 G6, B15 MS2; todo/group_gate.md §3,
 * todo/microsoft_integration.md) for directory-sync.js: an Azure link of kind `graph` (the
 * tenant's own app registration, trusting DBA's issuer by a federated credential) whose app holds
 * the `GroupMember.Read.All` application permission with admin consent. The link's owner names up
 * to ten Entra groups by object id, and DBA reads their transitive user members daily with an
 * app-only Graph token (`app-token`, never handed out). Facts land in the tenant's roster
 * (`entra|<tenant id>`) for the identity `microsoft|<tenant id>|<object id>`.
 *
 * Only the tenant's own users count (`userType` Member): a guest's object id here is not the id
 * they sign in with at home. A disabled account (`accountEnabled` false) is written out at once.
 * A daily read rather than Graph change notifications: one code path with Google, no subscription
 * to renew, and the same 3-day lapse when the link goes away.
 */
import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { MS_USER_AGENT } from './microsoft.js';
import { LINK_INSTANCE } from './watch-google-gmail.js';
import { DIRECTORY_LIMITS, directoryRoute, cleanGroups, addMember } from './directory-sync.js';

const GRAPH = 'https://graph.microsoft.com/v1.0/';
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PERMISSION = 'GroupMember.Read.All';
const list = v => Array.isArray(v) ? v : [];

async function graphGet(env, token, url) {
  assert(url.startsWith(GRAPH), 'directory_refused', 'Graph answered a next page off graph.microsoft.com', 502);
  const res = await vendorFetch(env)(url, {
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': MS_USER_AGENT }
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Graph answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'directory_not_found', message, 404);
  if (res.status === 401 || res.status === 403) assert(false, 'directory_refused', `Graph refused the group read; the link's app needs the ${PERMISSION} application permission with admin consent (${message})`, 403);
  assert(false, `microsoft_${res.status}`, message, res.status === 429 ? 429 : 502);
}

const appToken = async (env, account, linkId) => (await rpc(env.ACCOUNTS, account, 'app-token', { id: linkId })).access_token;

/** One group's user members (nested ones included), at most `pages` pages. A deleted group has none. */
async function readMembers(env, token, groupId) {
  const members = new Map();
  const q = new URLSearchParams({ $select: 'id,accountEnabled,userType', $top: String(DIRECTORY_LIMITS.pageSize) });
  let url = `${GRAPH}groups/${groupId}/transitiveMembers/microsoft.graph.user?${q}`;
  let pages = 0;
  do {
    let page;
    try { page = await graphGet(env, token, url); }
    catch (err) { if (err.code === 'directory_not_found') return { members, complete: true }; throw err; }
    for (const m of list(page.value)) {
      const sub = String(m.id ?? '').toLowerCase();
      if (!GUID.test(sub) || (m.userType !== undefined && m.userType !== null && m.userType !== 'Member')) continue;
      addMember(members, sub, m.accountEnabled !== false, true);
    }
    url = page['@odata.nextLink']; pages++;
  } while (url && pages < DIRECTORY_LIMITS.pages);
  return { members, complete: !url };
}

export const entraDirectoryAdapter = {
  provider: 'microsoft', roster: 'entra', flag: 'entra_directory', source: 'entra.graph', charge: 'edir', orgField: 'tenant_id', name: 'Entra group',
  doName: linkId => `microsoft:${LINK_INSTANCE}:${linkId}`,
  identity: (org, sub) => ({ provider: 'microsoft', instance: org, subject: sub }),

  cleanInput(body) {
    return { groups: cleanGroups(body?.groups, g => GUID.test(g), 'group object ids', 'an Entra group object id (a GUID)') };
  },

  /** The link must be the owner's live Azure link of kind graph. */
  checkLink(link) {
    assert(link.provider === 'microsoft' && link.kinds.includes('graph'), 'operation_not_allowed', 'Entra group sync needs an Azure link of kind graph', 409);
    assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409);
  },

  /** Each group read once now, so a wrong id or a missing permission is refused at once. */
  async setup(env, account, link, input) {
    const token = await appToken(env, account, link.id);
    const groups = [];
    for (const id of input.groups) {
      const g = await graphGet(env, token, `${GRAPH}groups/${id}?$select=id,displayName`).catch(err => {
        assert(err.code !== 'directory_not_found', 'unknown_group', `Entra knows no group ${id} in this tenant`, 409);
        throw err;
      });
      assert(String(g.id ?? '').toLowerCase() === id, 'unknown_group', `Graph answered another id for ${id}`, 502);
      groups.push({ id, name: String(g.displayName ?? '').slice(0, 256) });
    }
    return { org: link.target.tenant_id, groups };
  },

  async read(env, config, link) {
    const token = await appToken(env, config.account, config.link_id);
    const read = { org: link.target.tenant_id, groups: [] };
    for (const g of config.groups) read.groups.push({ id: g.id, ...(await readMembers(env, token, g.id)) });
    return read;
  }
};

/** `GET|PUT|DELETE /api/v1/microsoft/directory/:link`. */
export const entraDirectory = (route, request, env, auth) => directoryRoute(entraDirectoryAdapter, route, request, env, auth);

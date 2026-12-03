/**
 * Google Directory membership adapter (STATUS B17 VX7 G6, B16 GO2; todo/group_gate.md §3,
 * todo/google_integration.md §13.2) for directory-sync.js: a workspace link's owner names up to
 * ten Google groups and an admin user holding the Groups Reader role, and DBA reads those groups'
 * members daily with a delegated token for that admin (`admin.directory.customer.readonly` for the
 * customer id, `admin.directory.group.readonly` for groups and members; never handed out). Facts
 * land in the Workspace customer's roster (`google|<customer id>`). Organisation facts are for
 * users of the link's domains.
 */
import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { LINK_INSTANCE } from './watch-google-gmail.js';
import { DIRECTORY_LIMITS, directoryRoute, cleanGroups, addMember } from './directory-sync.js';

export { DIRECTORY_LIMITS, diff } from './directory-sync.js';

const API = 'https://admin.googleapis.com/admin/directory/v1';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
export const DIRECTORY_SCOPES = Object.freeze(['https://www.googleapis.com/auth/admin.directory.customer.readonly', 'https://www.googleapis.com/auth/admin.directory.group.readonly']);
const EMAIL_RE = /^[^@\s:/?#]{1,64}@([a-z0-9.-]{4,253})$/;
const GROUP_ID_RE = /^[0-9a-z]{6,40}$/;
const CUSTOMER_RE = /^C[0-9a-z]{5,20}$/;
const SUB_RE = /^[0-9]{1,255}$/;
const list = v => Array.isArray(v) ? v : [];
const domainOf = email => EMAIL_RE.exec(String(email ?? '').toLowerCase())?.[1];

async function dirCall(env, token, path) {
  const res = await vendorFetch(env)(`${API}/${path}`, {
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': UA }
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return data;
  const message = String(data.error?.message || `Google answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'directory_not_found', message, 404);
  if (res.status === 401 || res.status === 403) assert(false, 'directory_refused', `Google refused the Directory read; the admin user needs the Groups Reader role (${message})`, 403);
  assert(false, `google_${res.status}`, message, res.status === 429 ? 429 : 502);
}

const adminToken = async (env, account, linkId, admin) =>
  (await rpc(env.ACCOUNTS, account, 'delegated-token', { id: linkId, user: admin, scopes: DIRECTORY_SCOPES })).access_token;

async function customerId(env, token) {
  const { id } = await dirCall(env, token, 'customers/my_customer');
  assert(CUSTOMER_RE.test(id ?? ''), 'directory_refused', 'Google answered no Workspace customer id', 502);
  return id;
}

/** One group's user members (nested ones included), at most `pages` pages. A deleted group has none. */
async function readMembers(env, token, groupId, domains) {
  const members = new Map();
  let pageToken; let pages = 0;
  do {
    const q = new URLSearchParams({ maxResults: String(DIRECTORY_LIMITS.pageSize), includeDerivedMembership: 'true', ...(pageToken ? { pageToken } : {}) });
    let page;
    try { page = await dirCall(env, token, `groups/${encodeURIComponent(groupId)}/members?${q}`); }
    catch (err) { if (err.code === 'directory_not_found') return { members, complete: true }; throw err; }
    for (const m of list(page.members)) {
      if (m.type !== 'USER' || !SUB_RE.test(String(m.id ?? ''))) continue;
      addMember(members, String(m.id), m.status === undefined || m.status === 'ACTIVE', domains.has(domainOf(m.email)));
    }
    pageToken = page.nextPageToken; pages++;
  } while (pageToken && pages < DIRECTORY_LIMITS.pages);
  return { members, complete: !pageToken };
}

export const googleDirectoryAdapter = {
  provider: 'google', roster: 'google', flag: 'google_directory', source: 'google.directory', charge: 'gdir', orgField: 'customer_id', name: 'Google Directory',
  doName: linkId => `google:${LINK_INSTANCE}:${linkId}`,
  identity: (_org, sub) => ({ provider: 'google', subject: sub }),

  cleanInput(body) {
    const admin = String(body?.admin ?? '').toLowerCase();
    assert(EMAIL_RE.test(admin), 'invalid_directory', 'admin is the email of a Workspace admin with the Groups Reader role');
    return { admin, groups: cleanGroups(body?.groups, g => EMAIL_RE.test(g) || GROUP_ID_RE.test(g), 'group emails or ids', 'a group email or a Directory group id') };
  },

  /** The link must be the owner's live Google workspace link holding both Directory scopes. */
  checkLink(link) {
    assert(link.provider === 'google' && link.kinds.includes('workspace'), 'operation_not_allowed', 'Directory sync needs a Google workspace link', 409);
    assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409);
    const missing = DIRECTORY_SCOPES.filter(s => !link.target.delegated_scopes.includes(s));
    assert(!missing.length, 'scope_not_delegated', `This workspace link does not hold ${missing.join(', ')}`, 403);
  },

  /** As the admin: the customer id, and each group resolved to its id. */
  async setup(env, account, link, input) {
    const token = await adminToken(env, account, link.id, input.admin);
    const org = await customerId(env, token);
    const groups = [];
    for (const key of input.groups) {
      const g = await dirCall(env, token, `groups/${encodeURIComponent(key)}`).catch(err => {
        assert(err.code !== 'directory_not_found', 'unknown_group', `Google knows no group ${key} in this Workspace`, 409);
        throw err;
      });
      assert(GROUP_ID_RE.test(g.id ?? ''), 'unknown_group', `Google answered no usable id for ${key}`, 502);
      if (!groups.some(x => x.id === g.id)) groups.push({ id: g.id, email: String(g.email ?? '').toLowerCase().slice(0, 254) });
    }
    await rpc(env.PROVIDERS_DO, this.doName(link.id), 'save-install', { provider: 'google', instance: LINK_INSTANCE, id: link.id, target: { link: true, push_account: link.target.service_account }, account });
    return { org, groups, extra: { admin: input.admin } };
  },

  async read(env, config, link) {
    const token = await adminToken(env, config.account, config.link_id, config.admin);
    const domains = new Set(link.target.domains);
    const read = { org: await customerId(env, token), groups: [] };
    for (const g of config.groups) read.groups.push({ id: g.id, ...(await readMembers(env, token, g.id, domains)) });
    return read;
  }
};

/** `GET|PUT|DELETE /api/v1/google/directory/:link`. */
export const googleDirectory = (route, request, env, auth) => directoryRoute(googleDirectoryAdapter, route, request, env, auth);

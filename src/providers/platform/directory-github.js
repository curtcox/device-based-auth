/**
 * GitHub's daily membership reconcile (STATUS B12 GH7, B17 VX7 G6; todo/group_gate.md §3) for
 * directory-sync.js. GitHub's `organization` and `membership` webhooks write roster facts as they
 * happen, but they only say what changed: an organisation that installs DBA's GitHub App has an
 * empty roster until someone joins or leaves, and a webhook GitHub failed to deliver is never
 * repaired. The reconcile fixes both by reading the organisation's members (with who is an owner,
 * role `admin`) and up to ten named teams (child teams' members included) once a day with an
 * installation token narrowed to `members: read`, and writing what changed into the
 * organisation's roster (`github|<org id>`).
 *
 * The target is the organisation's installation, not a provider link: any DBA account that
 * connected it (`POST /api/v1/github/installations`) may start the sync, which that account then
 * keeps and pays for (`directory_sync` plus `directory_fact` per fact, as for Google and Entra);
 * an account that disconnects the installation stops it. Facts live 3 days, so the webhook keeps
 * them current within the day and a stopped reconcile lapses rather than revoking in bulk.
 */
import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { flagEnabled } from '../registry.js';
import githubAdapter, { GITHUB_USER_AGENT, signAppJwt } from './github.js';
import { DIRECTORY_LIMITS, directoryRoute, addMember } from './directory-sync.js';

const API = 'https://api.github.com';
const INSTANCE = githubAdapter.defaultInstance;
const SLUG_RE = /^[a-z0-9][a-z0-9_.-]{0,99}$/;
const DIGITS = /^[0-9]{1,20}$/;
/** GitHub pages hold 100; one run reads at most 100 pages (10 000 rows), as the other adapters. */
const PAGE_SIZE = 100;
const PAGE_BUDGET = 100;
const list = v => Array.isArray(v) ? v : [];
// The installation's ProviderDO (provider-do.js providerDoName, not imported: that module imports this one).
const doName = id => `github:${INSTANCE}:${id}`;

/** A narrowed installation token: `members: read` only, never handed out. */
async function membersToken(env, installationId) {
  try {
    return (await githubAdapter.mintInstallationToken(env, installationId, { permissions: { members: 'read' } })).access_token;
  } catch (err) {
    if (err.code === 'github_404') assert(false, 'not_found', 'GitHub no longer knows this installation', 404);
    if (['github_401', 'github_403', 'github_422'].includes(err.code)) assert(false, 'directory_refused', `GitHub refused a members:read token; the organisation must grant DBA's App the Members (read) permission (${err.message})`, 403);
    throw err;
  }
}

async function githubGet(env, token, url) {
  assert(url.startsWith(`${API}/`), 'directory_refused', 'GitHub answered a next page off api.github.com', 502);
  const res = await vendorFetch(env)(url, {
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': GITHUB_USER_AGENT }
  });
  const data = await res.json().catch(() => ({}));
  if (res.ok) return { data, next: /<([^>]+)>;\s*rel="next"/.exec(res.headers.get('Link') ?? '')?.[1] ?? null };
  const message = String(data.message || `GitHub answered HTTP ${res.status}`).slice(0, 300);
  if (res.status === 404) assert(false, 'directory_not_found', message, 404);
  if (res.status === 401 || res.status === 403) assert(false, 'directory_refused', `GitHub refused the member read (${message})`, 403);
  assert(false, `github_${res.status}`, message, res.status === 429 ? 429 : 502);
}

/** Users on a listing, page by page within the run's budget: { users: [{ id, login }], complete }. */
async function readUsers(env, token, path, budget) {
  const users = [];
  let url = `${API}${path}${path.includes('?') ? '&' : '?'}per_page=${PAGE_SIZE}`;
  while (url && budget.pages > 0) {
    budget.pages--;
    const { data, next } = await githubGet(env, token, url);
    for (const u of list(data)) if (DIGITS.test(String(u?.id ?? '')) && u.type !== 'Bot') users.push(String(u.id));
    url = next;
  }
  return { users, complete: !url };
}

/** The organisation's current login, from the installation (logins change; the id does not). */
async function orgLogin(env, install) {
  const res = await vendorFetch(env)(`${API}/app/installations/${encodeURIComponent(install.id)}`, {
    redirect: 'manual', signal: AbortSignal.timeout(10_000),
    headers: { Authorization: `Bearer ${await signAppJwt(env)}`, Accept: 'application/vnd.github+json', 'User-Agent': GITHUB_USER_AGENT }
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 404) assert(false, 'not_found', 'GitHub no longer knows this installation', 404);
  assert(res.ok, `github_${res.status}`, String(data.message || `GitHub answered HTTP ${res.status}`).slice(0, 300), 502);
  assert(String(data.account?.id ?? '') === String(install.target?.id ?? ''), 'directory_refused', 'The installation now belongs to another GitHub account', 409);
  return String(data.account.login);
}

/**
 * A team by id: its slug changes when renamed (and a new team may take the old one), so the slug
 * is checked against the id first, and otherwise looked up among the organisation's teams.
 */
async function teamMembers(env, token, login, team, budget) {
  const path = slug => `/orgs/${encodeURIComponent(login)}/teams/${encodeURIComponent(slug)}/members`;
  if (budget.pages <= 0) return { users: [], complete: false };
  budget.pages--;
  const same = await githubGet(env, token, `${API}/orgs/${encodeURIComponent(login)}/teams/${encodeURIComponent(team.slug)}`)
    .then(({ data }) => String(data?.id) === team.id, err => { if (err.code === 'directory_not_found') return false; throw err; });
  if (same) return readUsers(env, token, path(team.slug), budget);
  const found = await findTeam(env, token, login, team.id, budget);
  if (found.slug) return readUsers(env, token, path(found.slug), budget);
  // A deleted team has no members (its facts are written out); one not found before the page
  // budget ran out is unknown, so nothing is written out.
  return { users: [], complete: Boolean(found.gone) };
}

async function findTeam(env, token, login, id, budget) {
  let url = `${API}/orgs/${encodeURIComponent(login)}/teams?per_page=${PAGE_SIZE}`;
  while (url && budget.pages > 0) {
    budget.pages--;
    const { data, next } = await githubGet(env, token, url);
    const team = list(data).find(t => String(t?.id) === id);
    if (team) return { slug: String(team.slug) };
    url = next;
  }
  return { gone: !url };
}

export const githubDirectoryAdapter = {
  provider: 'github', roster: 'github', flag: 'github_directory', source: 'github.reconcile', charge: 'ghdir', orgField: 'org_id', name: 'GitHub membership',
  idRe: DIGITS, idField: 'installation_id',
  doName,
  identity: (_org, sub) => ({ provider: 'github', subject: sub }),

  /** The installation, as one of the DBA accounts that connected it sees it. */
  async load(env, account, id) {
    assert(flagEnabled(env, githubAdapter.flag), 'provider_not_available', `GitHub operator app is not enabled yet (flag ${githubAdapter.flag})`, 503);
    const { install } = await rpc(env.PROVIDERS_DO, doName(id), 'get-install');
    assert(install && (install.accounts || []).includes(account), 'not_found', `GitHub installation ${id} is not connected to this account`, 404);
    return install;
  },

  cleanInput(body) {
    const raw = body?.groups ?? [];
    const groups = (Array.isArray(raw) ? raw : []).map(g => String(g).trim().toLowerCase());
    assert(Array.isArray(raw) && groups.length <= DIRECTORY_LIMITS.groups && new Set(groups).size === groups.length, 'invalid_directory', `groups lists 0–${DIRECTORY_LIMITS.groups} distinct team slugs (the organisation itself is always read)`);
    assert(groups.every(g => SLUG_RE.test(g)), 'invalid_directory', 'Each group is a team slug, as in github.com/orgs/<org>/teams/<slug>');
    return { groups };
  },

  /** An organisation installation, live, that granted Members (read). */
  checkLink(install) {
    assert(install.account_kind === 'org', 'operation_not_allowed', 'Only an organisation installation has members to read', 409);
    assert(!install.revoked_at, 'not_found', 'This installation was uninstalled', 404);
    assert(!install.suspended, 'link_not_live', 'This installation is suspended', 409);
    assert(['read', 'write'].includes(install.permissions?.members), 'directory_refused', 'The organisation has not granted DBA\'s App the Members (read) permission', 403);
  },

  /** Each team resolved to its id now, so a wrong slug or a missing permission is refused at once. */
  async setup(env, _account, install, input) {
    const token = await membersToken(env, install.id);
    const login = await orgLogin(env, install);
    await readUsers(env, token, `/orgs/${encodeURIComponent(login)}/members?role=admin`, { pages: 1 });
    const groups = [];
    for (const slug of input.groups) {
      const { data } = await githubGet(env, token, `${API}/orgs/${encodeURIComponent(login)}/teams/${encodeURIComponent(slug)}`).catch(err => {
        assert(err.code !== 'directory_not_found', 'unknown_group', `GitHub knows no team ${slug} in ${login}`, 409);
        throw err;
      });
      assert(DIGITS.test(String(data.id ?? '')), 'unknown_group', `GitHub answered no team id for ${slug}`, 502);
      groups.push({ id: String(data.id), slug: String(data.slug ?? slug), name: String(data.name ?? '').slice(0, 256) });
    }
    return { org: String(install.target.id), groups };
  },

  async read(env, config, install) {
    const token = await membersToken(env, install.id);
    const login = await orgLogin(env, install);
    const budget = { pages: PAGE_BUDGET };
    const admins = await readUsers(env, token, `/orgs/${encodeURIComponent(login)}/members?role=admin`, budget);
    const everyone = await readUsers(env, token, `/orgs/${encodeURIComponent(login)}/members?role=all`, budget);
    const owners = new Set(admins.users);
    const members = new Map(everyone.users.map(id => [id, owners.has(id) ? { role: 'admin' } : {}]));
    const read = { org: String(install.target.id), orgMembers: { members, complete: everyone.complete && admins.complete }, groups: [] };
    for (const g of config.groups) {
      const { users, complete } = await teamMembers(env, token, login, g, budget);
      const team = new Map();
      for (const id of users) addMember(team, id, true, false);
      read.groups.push({ id: g.id, members: team, complete });
    }
    return read;
  }
};

/** `GET|PUT|DELETE /api/v1/github/directory/:installation`. */
export const githubDirectory = (route, request, env, auth) => directoryRoute(githubDirectoryAdapter, { ...route, params: { link: route.params.installation } }, request, env, auth);

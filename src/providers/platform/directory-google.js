/**
 * Google Directory membership adapter (STATUS B17 VX7 G6, B16 GO2; todo/group_gate.md §3,
 * todo/google_integration.md §13.2): a workspace link's owner names up to ten Google groups and an
 * admin user holding the Groups Reader role, and DBA reads those groups' members daily with a
 * delegated token for that admin (`admin.directory.customer.readonly` for the customer id,
 * `admin.directory.group.readonly` for groups and members; never handed out). What it learns lands
 * in the Workspace customer's roster (`google|<customer id>`) through recordMembership, so group
 * gates and `require.google` see it, and losing a membership offboards.
 *
 * - Group facts: each active user member (nested members included) is a member of the group; one
 *   who left, or is suspended, is written as no longer a member at once. Organisation facts (the
 *   group "" a gate's creator must hold): users of the link's domains seen active in a synced group;
 *   a suspended one is written out at once, one no longer seen lapses with its fact (3 days), since
 *   another group or link may still know them.
 * - Facts live 3 days and are rewritten when a day and a half old, so a stopped sync (deleted link,
 *   refusal, empty balance, DELETE) withdraws DBA's word within 3 days without mass revocation.
 * - Each run is charged before it writes: `directory_sync` plus `directory_fact` per fact written.
 *   The writes go out in batches from the link's ProviderDO alarm (`google:link:<id>`).
 */
import { assert, readJson } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { price } from '../../utils/pricing.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { flagEnabled } from '../registry.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { recordMembership } from '../../services/rosters.js';
import { LINK_INSTANCE, LINK_ID_RE } from './watch-google-gmail.js';

const API = 'https://admin.googleapis.com/admin/directory/v1';
const UA = 'devicebasedauth.org/1.0 (+https://devicebasedauth.org)';
export const DIRECTORY_SCOPES = Object.freeze(['https://www.googleapis.com/auth/admin.directory.customer.readonly', 'https://www.googleapis.com/auth/admin.directory.group.readonly']);
export const DIRECTORY_LIMITS = Object.freeze({ groups: 10, pages: 5, pageSize: 200, batch: 50 });
const DAY = 86_400_000;
const FACT_TTL_S = 3 * 86_400;
const REFRESH_MS = 36 * 3600_000;
const RETRY_MS = 3600_000;
const SOURCE = 'google.directory';
const EMAIL_RE = /^[^@\s:/?#]{1,64}@([a-z0-9.-]{4,253})$/;
const GROUP_ID_RE = /^[0-9a-z]{6,40}$/;
const CUSTOMER_RE = /^C[0-9a-z]{5,20}$/;
const SUB_RE = /^[0-9]{1,255}$/;
/** Refusals that stop the sync (the link or its grant is gone); anything else is retried hourly. */
const REFUSALS = new Set(['not_found', 'link_not_live', 'operation_not_allowed', 'mailbox_not_in_link', 'scope_not_delegated', 'delegation_refused', 'directory_refused']);
const doName = linkId => `google:${LINK_INSTANCE}:${linkId}`;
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

/** The link must be the owner's live Google workspace link holding both Directory scopes. */
function checkLink(link) {
  assert(link.provider === 'google' && link.kinds.includes('workspace'), 'operation_not_allowed', 'Directory sync needs a Google workspace link', 409);
  assert(link.status === 'live', 'link_not_live', `This link is ${link.status}; verify it first`, 409);
  const missing = DIRECTORY_SCOPES.filter(s => !link.target.delegated_scopes.includes(s));
  assert(!missing.length, 'scope_not_delegated', `This workspace link does not hold ${missing.join(', ')}`, 403);
}

const adminToken = async (env, account, linkId, admin) =>
  (await rpc(env.ACCOUNTS, account, 'delegated-token', { id: linkId, user: admin, scopes: DIRECTORY_SCOPES })).access_token;

async function customerId(env, token) {
  const { id } = await dirCall(env, token, 'customers/my_customer');
  assert(CUSTOMER_RE.test(id ?? ''), 'directory_refused', 'Google answered no Workspace customer id', 502);
  return id;
}

function cleanInput(body) {
  const admin = String(body?.admin ?? '').toLowerCase();
  assert(EMAIL_RE.test(admin), 'invalid_directory', 'admin is the email of a Workspace admin with the Groups Reader role');
  const groups = list(body?.groups).map(g => String(g).toLowerCase());
  assert(groups.length >= 1 && groups.length <= DIRECTORY_LIMITS.groups && new Set(groups).size === groups.length, 'invalid_directory', `groups lists 1–${DIRECTORY_LIMITS.groups} distinct group emails or ids`);
  assert(groups.every(g => EMAIL_RE.test(g) || GROUP_ID_RE.test(g)), 'invalid_directory', 'Each group is a group email or a Directory group id');
  return { admin, groups };
}

/** How a sync is shown: counts only, never who the members are. */
function view(linkId, c) {
  if (!c) return { link_id: linkId, status: 'off' };
  return {
    link_id: linkId, admin: c.admin, customer_id: c.customer_id, status: c.status,
    groups: c.groups.map(g => ({ id: g.id, email: g.email, members: c.counts?.[g.id] ?? null, ...(c.incomplete?.includes(g.id) ? { incomplete: true } : {}) })),
    ...(c.stopped_reason ? { stopped_reason: c.stopped_reason, stopped_at: c.stopped_at } : {}),
    created_at: c.created_at, last_sync_at: c.last_sync_at ?? null, next_sync_at: c.status === 'live' ? c.next_at : null,
    ...(c.last_error ? { last_error: c.last_error } : {})
  };
}

/**
 * `GET|PUT|DELETE /api/v1/google/directory/:link`. PUT checks the admin and groups with Google
 * now (resolving group emails to ids), saves the sync and charges `trust_change`; the first run
 * follows from the link's alarm. DELETE stops it: what it wrote lapses within 3 days.
 */
export async function googleDirectory(route, request, env, auth) {
  assert(flagEnabled(env, 'google_directory'), 'provider_not_available', 'Google Directory sync is not enabled yet (flag google_directory)', 503);
  const linkId = String(route.params.link ?? '');
  assert(LINK_ID_RE.test(linkId), 'not_found', 'Link not found', 404);
  const doId = doName(linkId);
  if (request.method === 'GET') {
    await rpc(env.ACCOUNTS, auth.account, 'get-link', { id: linkId });
    return view(linkId, (await rpc(env.PROVIDERS_DO, doId, 'directory-get', { account: auth.account })).config);
  }
  requireRecentSignIn(auth, 'change a Google Directory sync');
  if (request.method === 'DELETE') return { ...(await rpc(env.PROVIDERS_DO, doId, 'directory-stop', { account: auth.account })), link_id: linkId };
  const input = cleanInput(await readJson(request, 8192));
  const link = await rpc(env.ACCOUNTS, auth.account, 'get-link', { id: linkId });
  checkLink(link);
  const fee = price('trust_change');
  await rpc(env.ACCOUNTS, auth.account, 'provider-preflight', { provider: 'google', amount: fee });
  const token = await adminToken(env, auth.account, linkId, input.admin);
  const customer = await customerId(env, token);
  const groups = [];
  for (const key of input.groups) {
    const g = await dirCall(env, token, `groups/${encodeURIComponent(key)}`).catch(err => {
      assert(err.code !== 'directory_not_found', 'unknown_group', `Google knows no group ${key} in this Workspace`, 409);
      throw err;
    });
    assert(GROUP_ID_RE.test(g.id ?? ''), 'unknown_group', `Google answered no usable id for ${key}`, 502);
    if (!groups.some(x => x.id === g.id)) groups.push({ id: g.id, email: String(g.email ?? '').toLowerCase().slice(0, 254) });
  }
  await rpc(env.PROVIDERS_DO, doId, 'save-install', { provider: 'google', instance: LINK_INSTANCE, id: linkId, target: { link: true, push_account: link.target.service_account }, account: auth.account });
  const { config } = await rpc(env.PROVIDERS_DO, doId, 'directory-put', { config: { account: auth.account, link_id: linkId, admin: input.admin, groups, customer_id: customer } });
  const charged = await rpc(env.ACCOUNTS, auth.account, 'provider-charge', { id: `gdir-set-${linkId}-${config.created_at}`, kind: 'trust_change', amount: fee, detail: { provider: 'google', link_id: linkId, directory: true } });
  return { ...view(linkId, config), cost_microdollars: charged.charged };
}

/** ProviderDO ops on its storage (`dir:config`, `dir:u:<sub>`, `dir:todo:<n>`). */
export const directoryOps = {
  async put(storage, setAlarm, { config }, now) {
    // A new sync starts from scratch: pending writes of an earlier one are dropped.
    await deleteAll(storage, 'dir:todo:');
    const saved = { ...config, status: 'live', created_at: now, next_at: now, run: (await storage.get('dir:config'))?.run ?? 0 };
    await storage.put('dir:config', saved);
    await setAlarm(now);
    return { config: saved };
  },
  async get(storage, { account }) {
    const config = await storage.get('dir:config');
    return { config: config?.account === account ? config : null };
  },
  async stop(storage, setAlarm, { account }, now) {
    const config = await storage.get('dir:config');
    assert(config?.account === account, 'not_found', 'This link has no Directory sync', 404);
    await storage.delete('dir:config');
    await deleteAll(storage, 'dir:todo:');
    await setAlarm(now);
    return { stopped: true };
  }
};

async function deleteAll(storage, prefix) {
  for (;;) {
    const keys = [...(await storage.list({ prefix, limit: 128 })).keys()];
    if (!keys.length) return;
    await storage.delete(keys);
  }
}

/** The ProviderDO alarm's Directory work. Returns when it next needs a wake-up, or null. */
export async function syncDirectory(env, storage, now) {
  const config = await storage.get('dir:config');
  const live = config?.status === 'live';
  const [pending] = await storage.list({ prefix: 'dir:todo:', limit: 1 });
  if (pending) {
    if (live) await applyBatch(env, storage, pending);
    else await storage.delete(pending[0]);
    return now + 1000;
  }
  if (!live) {
    // Stopped or deleted: forget the snapshot (its facts lapse on their own).
    const keys = [...(await storage.list({ prefix: 'dir:u:', limit: 128 })).keys()];
    if (keys.length) await storage.delete(keys);
    return keys.length ? now + 1000 : null;
  }
  if (!flagEnabled(env, 'google_directory')) return now + RETRY_MS;
  if (config.next_at > now) return config.next_at;
  return runSync(env, storage, config, now);
}

async function applyBatch(env, storage, [key, batch]) {
  for (let i = 0; i < batch.facts.length; i++) {
    const [sub, group, member] = batch.facts[i];
    try {
      await recordMembership(env, { provider: 'google', subject: sub }, { provider: 'google', org: batch.customer, ...(group ? { group } : {}), member: Boolean(member), ttl_s: FACT_TTL_S, source: SOURCE });
    } catch (err) {
      // A refusal (a full roster or membership cache) skips the fact; anything else retries the rest.
      if (!(err.status >= 400 && err.status < 500)) {
        await storage.put(key, { ...batch, facts: batch.facts.slice(i) });
        return;
      }
    }
  }
  await storage.delete(key);
}

async function runSync(env, storage, config, now) {
  const save = c => storage.put('dir:config', c);
  const fail = async err => {
    if ((REFUSALS.has(err.code) && err.status !== 502) || err.status === 402) {
      await save({ ...config, status: 'stopped', stopped_reason: err.code, stopped_at: now });
      return now + 1000;
    }
    await save({ ...config, next_at: now + RETRY_MS, last_error: { code: String(err.code ?? 'error').slice(0, 64), message: String(err.message ?? '').slice(0, 200), at: now } });
    return now + RETRY_MS;
  };
  let link; let read;
  try {
    link = await rpc(env.ACCOUNTS, config.account, 'get-link', { id: config.link_id });
    checkLink(link);
    const token = await adminToken(env, config.account, config.link_id, config.admin);
    read = { customer: await customerId(env, token), groups: [] };
    for (const g of config.groups) read.groups.push({ id: g.id, ...(await readMembers(env, token, g.id)) });
  } catch (err) { return fail(err); }

  const { facts, rows } = diff(config, read, new Set(link.target.domains), await storage.list({ prefix: 'dir:u:' }), now);
  try {
    await rpc(env.ACCOUNTS, config.account, 'provider-charge', {
      id: `gdir-${config.link_id}-${config.created_at}-${config.run + 1}`, kind: 'directory_sync', amount: price('directory_sync') + facts.length * price('directory_fact'),
      detail: { provider: 'google', link_id: config.link_id, facts: facts.length }
    });
  } catch (err) {
    return fail(err.status === 402 ? { code: 'insufficient_balance', status: 402 } : err);
  }
  for (const [sub, row] of rows) if (row) await storage.put(`dir:u:${sub}`, row);
  const gone = [...rows].filter(([, r]) => !r).map(([s]) => `dir:u:${s}`);
  for (let i = 0; i < gone.length; i += 128) await storage.delete(gone.slice(i, i + 128));
  for (let i = 0; i < facts.length; i += DIRECTORY_LIMITS.batch) {
    await storage.put(`dir:todo:${String(config.run + 1).padStart(8, '0')}:${String(i).padStart(6, '0')}`, { customer: read.customer, facts: facts.slice(i, i + DIRECTORY_LIMITS.batch) });
  }
  const { last_error: _e, ...rest } = config;
  await save({
    ...rest, customer_id: read.customer, run: config.run + 1, last_sync_at: now, next_at: now + DAY, last_facts: facts.length,
    counts: Object.fromEntries(read.groups.map(g => [g.id, [...g.members.values()].filter(m => m.active).length])),
    incomplete: read.groups.filter(g => !g.complete).map(g => g.id)
  });
  return now + 1000;
}

/** One group's user members (nested ones included), at most `pages` pages. A deleted group has none. */
async function readMembers(env, token, groupId) {
  const members = new Map();
  let pageToken; let pages = 0;
  do {
    const q = new URLSearchParams({ maxResults: String(DIRECTORY_LIMITS.pageSize), includeDerivedMembership: 'true', ...(pageToken ? { pageToken } : {}) });
    let page;
    try { page = await dirCall(env, token, `groups/${encodeURIComponent(groupId)}/members?${q}`); }
    catch (err) { if (err.code === 'directory_not_found') return { members, complete: true }; throw err; }
    for (const m of list(page.members)) {
      if (m.type !== 'USER' || !SUB_RE.test(String(m.id ?? ''))) continue;
      const active = m.status === undefined || m.status === 'ACTIVE';
      members.set(String(m.id), { active: (members.get(String(m.id))?.active ?? false) || active, domain: domainOf(m.email) });
    }
    pageToken = page.nextPageToken; pages++;
  } while (pageToken && pages < DIRECTORY_LIMITS.pages);
  return { members, complete: !pageToken };
}

/**
 * What changed since the snapshot (`dir:u:<sub>` → { g: { group id → written at }, o?: written at }):
 * the facts to write (removals first) and the snapshot rows to rewrite (null deletes).
 */
export function diff(config, read, domains, snapshot, now) {
  const seen = new Map();
  for (const g of read.groups) {
    for (const [sub, m] of g.members) {
      const s = seen.get(sub) ?? { groups: new Map(), domain: false, suspended: false };
      s.groups.set(g.id, m.active);
      if (domains.has(m.domain)) { s.domain = true; if (!m.active) s.suspended = true; }
      seen.set(sub, s);
    }
  }
  const complete = new Set(read.groups.filter(g => g.complete).map(g => g.id));
  const subs = new Set([...[...snapshot.keys()].map(k => k.slice('dir:u:'.length)), ...seen.keys()]);
  const adds = []; const removals = []; const rows = new Map();
  const due = t => !t || now - t >= REFRESH_MS;
  for (const sub of subs) {
    const before = snapshot.get(`dir:u:${sub}`) ?? { g: {} };
    const s = seen.get(sub);
    const after = { g: {} };
    for (const { id } of config.groups) {
      const was = before.g[id]; const active = s?.groups.get(id);
      if (active) { if (due(was)) { adds.push([sub, id, 1]); after.g[id] = now; } else after.g[id] = was; }
      else if (was) { if (active === false || complete.has(id)) removals.push([sub, id, 0]); else after.g[id] = was; }
    }
    if (s?.domain && s.suspended) { if (before.o) removals.push([sub, '', 0]); }
    else if (s?.domain && [...s.groups.values()].some(Boolean)) {
      if (due(before.o)) { adds.push([sub, '', 1]); after.o = now; } else after.o = before.o;
    }
    const empty = !Object.keys(after.g).length && !after.o;
    if (JSON.stringify(after) !== JSON.stringify(before)) rows.set(sub, empty ? null : after);
  }
  return { facts: [...removals, ...adds], rows };
}

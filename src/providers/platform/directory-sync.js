/**
 * Directory membership syncs on a provider link (task B17 VX7 G6; todo/group_gate.md §3): the
 * link's owner names up to ten groups, and DBA reads their members daily and writes what changed
 * into the organisation's roster through recordMembership, so group gates and `require.<provider>`
 * see it, and losing a membership offboards. The vendor halves are adapters:
 * directory-google.js (Google Directory on a workspace link), directory-entra.js (Microsoft
 * Graph on an Azure `graph` link) and directory-github.js (an organisation's GitHub App
 * installation: the daily reconcile beside its membership webhooks).
 *
 * - Group facts: each active user member (nested members included) is a member of the group; one
 *   who left, or is suspended or disabled, is written as no longer a member at once. Organisation
 *   facts (the group "" a gate's creator must hold): members the adapter marks as the
 *   organisation's own users, seen active in a synced group; a suspended one is written out at
 *   once, one no longer seen lapses with its fact (3 days), since another group or link may still
 *   know them.
 * - Facts live 3 days and are rewritten when a day and a half old, so a stopped sync (deleted link,
 *   refusal, empty balance, DELETE) withdraws DBA's word within 3 days without mass revocation.
 * - Each run is charged before it writes: `directory_sync` plus `directory_fact` per fact written.
 *   The writes go out in batches from the link's ProviderDO alarm (`<provider>:link:<id>`).
 *
 * An adapter: { provider, roster, flag, source, charge, orgField, name, doName(linkId),
 * cleanInput(body), checkLink(link), setup(env, account, link, input) → { org, groups, extra? },
 * read(env, config, link) → { org, groups: [{ id, members: Map(sub → { active, org }), complete }],
 * orgMembers?: { members: Map(sub → { role? }), complete } }, identity(org, sub) }, and for a
 * target that is not a provider link: idRe, idField (how the view names it) and
 * load(env, account, id) in place of the account's `get-link`.
 *
 * `orgMembers` is for a vendor that lists the organisation itself (GitHub): its members get
 * organisation facts (with their role) whether or not they are in a synced group, and one missing
 * from a complete list is written out at once.
 */
import { assert, readJson } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { price } from '../../utils/pricing.js';
import { flagEnabled } from '../registry.js';
import { requireRecentSignIn } from '../../auth/reverify.js';
import { recordMembership } from '../../services/rosters.js';
import { withProviderHold } from './hold.js';
import { LINK_ID_RE } from './watch-google-gmail.js';
import { DAY, HOUR, DAY_SECONDS } from '../../utils/time.js';

/** Bounds shared by every adapter: 10 groups × 5 pages × 200 members keeps a snapshot ≤ 10 000 rows. */
export const DIRECTORY_LIMITS = Object.freeze({ groups: 10, pages: 5, pageSize: 200, batch: 50 });
/** How long a fact a sync (or GitHub's membership webhook) writes lives unless rewritten. */
export const FACT_TTL_S = 3 * DAY_SECONDS;
const REFRESH_MS = 36 * HOUR;
const RETRY_MS = HOUR;
/** Refusals that stop the sync (the link or its grant is gone); anything else is retried hourly. */
const REFUSALS = new Set(['not_found', 'link_not_live', 'operation_not_allowed', 'mailbox_not_in_link', 'scope_not_delegated', 'delegation_refused', 'directory_refused']);

/** Groups named in a PUT: 1–10 distinct, each passing `valid` (`many` and `one` name them). */
export function cleanGroups(raw, valid, many, one) {
  const groups = (Array.isArray(raw) ? raw : []).map(g => String(g).toLowerCase());
  assert(groups.length >= 1 && groups.length <= DIRECTORY_LIMITS.groups && new Set(groups).size === groups.length, 'invalid_directory', `groups lists 1–${DIRECTORY_LIMITS.groups} distinct ${many}`);
  assert(groups.every(valid), 'invalid_directory', `Each group is ${one}`);
  return groups;
}

/** How a sync is shown: counts only, never who the members are. */
function view(adapter, linkId, c) {
  const idField = adapter.idField ?? 'link_id';
  if (!c) return { [idField]: linkId, status: 'off' };
  return {
    [idField]: linkId, ...(c.admin ? { admin: c.admin } : {}), [adapter.orgField]: c.org, status: c.status,
    groups: c.groups.map(g => ({ ...g, members: c.counts?.[g.id] ?? null, ...(c.incomplete?.includes(g.id) ? { incomplete: true } : {}) })),
    ...(c.org_count != null ? { org_members: c.org_count, ...(c.org_incomplete ? { org_incomplete: true } : {}) } : {}),
    ...(c.stopped_reason ? { stopped_reason: c.stopped_reason, stopped_at: c.stopped_at } : {}),
    created_at: c.created_at, last_sync_at: c.last_sync_at ?? null, next_sync_at: c.status === 'live' ? c.next_at : null,
    ...(c.last_error ? { last_error: c.last_error } : {})
  };
}

/**
 * `GET|PUT|DELETE /api/v1/<provider>/directory/:link`. PUT checks the groups with the vendor now
 * (resolving names to ids), saves the sync and charges `trust_change`; the first run follows from
 * the link's alarm. DELETE stops it: what it wrote lapses within 3 days.
 */
export async function directoryRoute(adapter, route, request, env, auth) {
  assert(flagEnabled(env, adapter.flag), 'provider_not_available', `${adapter.name} sync is not enabled yet (flag ${adapter.flag})`, 503);
  const linkId = String(route.params.link ?? '');
  assert((adapter.idRe ?? LINK_ID_RE).test(linkId), 'not_found', 'Link not found', 404);
  const doId = adapter.doName(linkId);
  if (request.method === 'GET') {
    await loadTarget(env, adapter, auth.account, linkId);
    return view(adapter, linkId, (await rpc(env.PROVIDERS_DO, doId, 'directory-get', { account: auth.account })).config);
  }
  requireRecentSignIn(auth, `change a ${adapter.name} sync`);
  if (request.method === 'DELETE') return { ...(await rpc(env.PROVIDERS_DO, doId, 'directory-stop', { account: auth.account })), [adapter.idField ?? 'link_id']: linkId };
  const input = adapter.cleanInput(await readJson(request, 8192));
  const link = await loadTarget(env, adapter, auth.account, linkId);
  adapter.checkLink(link);
  const fee = price('trust_change');
  return withProviderHold(env, auth.account, { provider: adapter.provider, kind: 'trust_change', amount: fee }, async ({ charge }) => {
    const { org, groups, extra } = await adapter.setup(env, auth.account, link, input);
    const { config } = await rpc(env.PROVIDERS_DO, doId, 'directory-put', { config: { provider: adapter.provider, account: auth.account, link_id: linkId, org, groups, ...extra } });
    const charged = await charge(fee, { provider: adapter.provider, link_id: linkId, directory: true });
    return { ...view(adapter, linkId, config), cost_microdollars: charged.charged };
  });
}

/** The sync's target (a provider link, or what the adapter loads), as `account` may use it. */
const loadTarget = (env, adapter, account, id) => adapter.load ? adapter.load(env, account, id) : rpc(env.ACCOUNTS, account, 'get-link', { id });

/** ProviderDO ops on its storage (`dir:config`, `dir:u:<sub>`, `dir:todo:<n>`). */
export const directoryOps = {
  async put(storage, setAlarm, { config }, now) {
    const earlier = await storage.get('dir:config');
    // A target several accounts share (a GitHub installation) carries one sync, kept by whoever set
    // it up while it runs; a stopped one (say its keeper left) may be taken over.
    assert(!earlier || earlier.account === config.account || earlier.status !== 'live','directory_in_use', 'Another DBA account keeps this sync; it must stop it first', 409);
    // A new sync starts from scratch: pending writes of an earlier one are dropped.
    await deleteAll(storage, 'dir:todo:');
    const saved = { ...config, status: 'live', created_at: now, next_at: now, run: earlier?.run ?? 0 };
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
    assert(config?.account === account, 'not_found', 'This link has no directory sync', 404);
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

/**
 * The ProviderDO alarm's directory work, with `adapters` by provider. Returns when it next needs
 * a wake-up, or null.
 */
export async function syncDirectory(env, storage, now, adapters) {
  const config = await storage.get('dir:config');
  const adapter = config && adapters[config.provider];
  const live = config?.status === 'live' && Boolean(adapter);
  const [pending] = await storage.list({ prefix: 'dir:todo:', limit: 1 });
  if (pending) {
    if (live) await applyBatch(env, storage, adapter, pending);
    else await storage.delete(pending[0]);
    return now + 1000;
  }
  if (!live) {
    // Stopped or deleted: forget the snapshot (its facts lapse on their own).
    const keys = [...(await storage.list({ prefix: 'dir:u:', limit: 128 })).keys()];
    if (keys.length) await storage.delete(keys);
    return keys.length ? now + 1000 : null;
  }
  if (!flagEnabled(env, adapter.flag)) return now + RETRY_MS;
  if (config.next_at > now) return config.next_at;
  return runSync(env, storage, adapter, config, now);
}

async function applyBatch(env, storage, adapter, [key, batch]) {
  for (let i = 0; i < batch.facts.length; i++) {
    const [sub, group, member, role] = batch.facts[i];
    try {
      await recordMembership(env, adapter.identity(batch.org, sub), { provider: adapter.roster, org: batch.org, ...(group ? { group } : {}), ...(role ? { role } : {}), member: Boolean(member), ttl_s: FACT_TTL_S, source: adapter.source });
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

async function runSync(env, storage, adapter, config, now) {
  const save = c => storage.put('dir:config', c);
  const fail = async err => {
    if ((REFUSALS.has(err.code) && err.status !== 502) || err.status === 402) {
      await save({ ...config, status: 'stopped', stopped_reason: err.code, stopped_at: now });
      return now + 1000;
    }
    await save({ ...config, next_at: now + RETRY_MS, last_error: { code: String(err.code ?? 'error').slice(0, 64), message: String(err.message ?? '').slice(0, 200), at: now } });
    return now + RETRY_MS;
  };
  let read;
  try {
    const link = await loadTarget(env, adapter, config.account, config.link_id);
    adapter.checkLink(link);
    read = await adapter.read(env, config, link);
  } catch (err) { return fail(err); }

  const { facts, rows } = diff(config, read, await storage.list({ prefix: 'dir:u:' }), now);
  try {
    await rpc(env.ACCOUNTS, config.account, 'provider-charge', {
      id: `${adapter.charge}-${config.link_id}-${config.created_at}-${config.run + 1}`, kind: 'directory_sync', amount: price('directory_sync') + facts.length * price('directory_fact'),
      detail: { provider: adapter.provider, link_id: config.link_id, facts: facts.length }
    });
  } catch (err) {
    return fail(err.status === 402 ? { code: 'insufficient_balance', status: 402 } : err);
  }
  for (const [sub, row] of rows) if (row) await storage.put(`dir:u:${sub}`, row);
  const gone = [...rows].filter(([, r]) => !r).map(([s]) => `dir:u:${s}`);
  for (let i = 0; i < gone.length; i += 128) await storage.delete(gone.slice(i, i + 128));
  for (let i = 0; i < facts.length; i += DIRECTORY_LIMITS.batch) {
    await storage.put(`dir:todo:${String(config.run + 1).padStart(8, '0')}:${String(i).padStart(6, '0')}`, { org: read.org, facts: facts.slice(i, i + DIRECTORY_LIMITS.batch) });
  }
  const { last_error: _e, ...rest } = config;
  await save({
    ...rest, org: read.org, run: config.run + 1, last_sync_at: now, next_at: now + DAY, last_facts: facts.length,
    counts: Object.fromEntries(read.groups.map(g => [g.id, [...g.members.values()].filter(m => m.active).length])),
    incomplete: read.groups.filter(g => !g.complete).map(g => g.id),
    ...(read.orgMembers ? { org_count: read.orgMembers.members.size, org_incomplete: !read.orgMembers.complete } : {})
  });
  return now + 1000;
}

/** Add one member seen on a page; a member seen twice (nested groups) is active if either is. */
export function addMember(members, sub, active, org) {
  const was = members.get(sub);
  members.set(sub, { active: (was?.active ?? false) || active, org: (was?.org ?? false) || org });
}

/** Each user on the groups' pages: { groups: id → active, org, suspended }. */
function seenUsers(groups) {
  const seen = new Map();
  for (const g of groups) {
    for (const [sub, m] of g.members) {
      const s = seen.get(sub) ?? { groups: new Map(), org: false, suspended: false };
      s.groups.set(g.id, m.active);
      if (m.org) { s.org = true; if (!m.active) s.suspended = true; }
      seen.set(sub, s);
    }
  }
  return seen;
}

/**
 * One fact's next state from when it was last written: `state` is true (holds), false (does not) or
 * undefined (this run cannot tell, so it stays). Returns { at?: when it was written, write?: 1 | 0 }.
 */
function settle(was, state, now, changed = false) {
  if (state) return !was || now - was >= REFRESH_MS || changed ? { at: now, write: 1 } : { at: was };
  if (!was) return {};
  return state === false ? { write: 0 } : { at: was };
}

/** Whether a user is the organisation's, going by the groups alone, and so with no role. */
function orgFromGroups(user) {
  if (user?.org && !user.suspended && [...user.groups.values()].some(Boolean)) return { state: true };
  // Nobody listed them as the organisation's: the fact lapses without a removal.
  return user?.org && user.suspended ? { state: false } : { lapses: true };
}

/** The same from the organisation's own list, whose members' facts carry their role. */
function orgFromList(listed, sub, before) {
  const member = listed.members.get(sub);
  if (member) return { state: true, role: member.role };
  return listed.complete ? { state: false } : { state: undefined, role: before.r };
}

/**
 * What changed since the snapshot (`dir:u:<sub>` → { g: { group id → written at }, o?: written at }):
 * the facts to write (removals first) and the snapshot rows to rewrite (null deletes). A member
 * is `{ active, org }`: `org` marks the organisation's own users, who get organisation facts.
 */
export function diff(config, read, snapshot, now) {
  const seen = seenUsers(read.groups);
  const complete = new Set(read.groups.filter(g => g.complete).map(g => g.id));
  const listed = read.orgMembers;
  const subs = new Set([...[...snapshot.keys()].map(k => k.slice('dir:u:'.length)), ...seen.keys(), ...(listed?.members.keys() ?? [])]);
  const adds = []; const removals = []; const rows = new Map();
  const record = (sub, group, write, role) => {
    if (write === 1) adds.push([sub, group, 1, ...(role ? [role] : [])]);
    if (write === 0) removals.push([sub, group, 0]);
  };
  for (const sub of subs) {
    const before = snapshot.get(`dir:u:${sub}`) ?? { g: {} };
    const user = seen.get(sub);
    const after = { g: {} };
    for (const { id } of config.groups) {
      const { at, write } = settle(before.g[id], user?.groups.get(id) ?? (complete.has(id) ? false : undefined), now);
      if (at) after.g[id] = at;
      record(sub, id, write);
    }
    const org = listed ? orgFromList(listed, sub, before) : orgFromGroups(user);
    if (!org.lapses) {
      // A changed role rewrites the fact even when it is not due.
      const { at, write } = settle(before.o, org.state, now, Boolean(listed) && (before.r ?? null) !== (org.role ?? null));
      if (at) { after.o = at; if (org.role) after.r = org.role; }
      record(sub, '', write, org.role);
    }
    const empty = !Object.keys(after.g).length && !after.o;
    if (JSON.stringify(after) !== JSON.stringify(before)) rows.set(sub, empty ? null : after);
  }
  return { facts: [...removals, ...adds], rows };
}

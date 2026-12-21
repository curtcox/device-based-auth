import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { RECORD_RETENTION_MS } from './shared.js';
import { alreadyMade, chargeList, credentialsNaming, listPrice, madeBy, publishLists, schedulePublish } from './published-lists.js';
import { NAMED_LIST_KINDS, NAMED_LIST_LIMITS, namedListKind, namedListUri, namedListKey, namedListUnits, isNarrowingChange, publishNamedList } from '../../services/named-lists.js';

/** A kind of list as codes and audit entries name it: area_list, hours_list, role. */
const listName = kind => kind === 'role' ? 'role' : `${kind}_list`;
const metaKey = id => `nl:${id}`;
const bodyKey = id => `nlb:${id}`;
const names = (grant, id) => [...(grant?.where?.lists || []), ...(grant?.when?.lists || [])].some(l => l?.id === id) || (grant?.resources || []).includes(`role:${id}`);

/**
 * Issuance, in the transaction: every area list (`where.lists`) and hours list (`when.lists`) a
 * grant names must be one of this account's live lists (done/named_area_lists.md).
 */
export async function checkNamedListsForIssue(tx, grants, now) {
  for (const [i, grant] of grants.entries()) {
    for (const [refs, kind] of [[grant?.where?.lists, 'area'], [grant?.when?.lists, 'hours']]) {
      for (const l of refs || []) {
        const meta = await tx.get(metaKey(l.id));
        assert(meta && meta.kind === kind && !meta.deleted_at && meta.paid_until > now, `unknown_${kind}_list`, `grants[${i}]: ${kind} list ${l.id} is not one of this account's lists (GET /api/v1/${kind}-lists lists them)`, 400);
      }
    }
  }
}

/** What a create or replace costs: the address-list prices (task D17), by started 16 KiB of body. */
const namedListPrice = (body, paidUntil, now) => listPrice(namedListUnits(body), paidUntil, now);

/**
 * Named area and hours lists: stored per account, published to R2 like address lists. Mixed into
 * AccountDO (account-do.js): `this` is the account's object.
 */
export class AccountNamedLists {
  visibleNamedList(meta) {
    return { id: meta.id, kind: meta.kind, name: meta.name, uri: namedListUri(this.env, meta.id), ver: meta.ver, created_at: meta.created_at, updated_at: meta.updated_at, published_at: meta.published_at ?? null, published_until: meta.paid_until };
  }

  async liveNamedList(tx, id, kind) {
    const meta = await tx.get(metaKey(id));
    assert(meta && !meta.deleted_at && (!kind || meta.kind === kind), 'not_found', `${kind ? NAMED_LIST_KINDS[kind].label : 'List'} not found`.replace(/^./, c => c.toUpperCase()), 404);
    return meta;
  }

  async op_list_named_lists({ kind }) {
    const rows = await this.storage.list({ prefix: 'nl:' });
    return { items: [...rows.values()].filter(m => !m.deleted_at && m.kind === kind).map(m => this.visibleNamedList(m)) };
  }

  /** The list with its body, and the live credentials naming it (to show before a change or delete). */
  async op_get_named_list({ id, kind }, now) {
    return this.tx(async tx => {
      const meta = await this.liveNamedList(tx, id, kind);
      const used_by = await credentialsNaming(tx, g => names(g, id), now);
      return { ...this.visibleNamedList(meta), ...(await tx.get(bodyKey(id))), used_by };
    });
  }

  async op_create_named_list({ kind, input }, now) {
    const meta = await this.tx(async tx => {
      const live = [...(await tx.list({ prefix: 'nl:' })).values()].filter(m => !m.deleted_at && m.kind === kind).length;
      assert(live < NAMED_LIST_LIMITS.perAccount, `too_many_${listName(kind)}s`, `An account can have up to ${NAMED_LIST_LIMITS.perAccount} ${NAMED_LIST_KINDS[kind].label}s; delete one first`, 409);
      const id = randomId(NAMED_LIST_KINDS[kind].prefix, 26);
      const cost = namedListPrice(input.body, 0, now);
      await chargeList(tx, id, cost, now);
      const created = { id, kind, name: input.name, ver: 1, created_at: now, updated_at: now, published_at: null, paid_until: now + RECORD_RETENTION_MS, cost_microdollars: cost.amount };
      await tx.put(bodyKey(id), input.body);
      await schedulePublish(this, tx, created, now);
      await tx.put(metaKey(id), created);
      await this.audit(tx, now, `${listName(kind)}.created`, { id });
      return created;
    });
    await this.publishDueNamedLists(now);
    return { ...this.visibleNamedList(await this.storage.get(metaKey(meta.id))), cost_microdollars: meta.cost_microdollars };
  }

  /** What a create (no id) or a replace would cost now (the dry run's quote). Changes nothing. */
  async op_named_list_quote({ id, kind, body }, now) {
    const paidUntil = id === undefined ? 0 : (await this.tx(tx => this.liveNamedList(tx, id, kind))).paid_until;
    return { price_microdollars: namedListPrice(body, paidUntil, now).amount };
  }

  /**
   * Replace the body (and the name, if sent). With `narrow_only` (the caller has no recent
   * sign-in) only a change that removes entries is allowed: 403 needs_recent_sign_in otherwise.
   */
  async op_replace_named_list({ id, kind, input, narrow_only = false, approved = null }, now) {
    return this.changeNamedList({ id, kind, name: input.name, narrow_only, approved, change: () => input.body }, now);
  }

  /**
   * Put `change(body)` in place of a list's body, charged and published like any replace.
   * A change that answers null changes nothing and costs nothing.
   */
  async changeNamedList({ id, kind, name, narrow_only = false, approved = null, change }, now) {
    const cost = await this.tx(async tx => {
      const meta = await this.liveNamedList(tx, id, kind);
      if (alreadyMade(meta, approved)) return 0;
      const before = await tx.get(bodyKey(id));
      const body = change(before);
      if (!body) return 0;
      const narrowing = isNarrowingChange(kind, before, body);
      assert(!narrow_only || narrowing, 'needs_recent_sign_in', 'This change may widen the list', 403);
      const priced = namedListPrice(body, meta.paid_until, now);
      await chargeList(tx, id, priced, now);
      Object.assign(meta, { ...madeBy(approved), ...(name ? { name } : {}), ver: meta.ver + 1, updated_at: now, paid_until: Math.max(meta.paid_until, now + RECORD_RETENTION_MS) });
      await tx.put(bodyKey(id), body);
      await schedulePublish(this, tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, `${listName(kind)}.replaced`, { id, ver: meta.ver, narrowing });
      return priced.amount;
    });
    await this.publishDueNamedLists(now);
    return { ...this.visibleNamedList(await this.storage.get(metaKey(id))), cost_microdollars: cost };
  }

  /** Delete: a signed tombstone replaces the list, so every grant naming it stops matching. */
  async op_delete_named_list({ id, kind, approved = null }, now) {
    await this.tx(async tx => {
      if (alreadyMade(await tx.get(metaKey(id)), approved)) return;
      const meta = await this.liveNamedList(tx, id, kind);
      await tx.delete(bodyKey(id));
      Object.assign(meta, { ...madeBy(approved), ver: meta.ver + 1, deleted_at: now, updated_at: now });
      await schedulePublish(this, tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, `${listName(kind)}.deleted`, { id });
    });
    await this.publishDueNamedLists(now);
    return { id, deleted: true };
  }

  /** Publish what is due, re-sign what is getting old, purge long-deleted lists; when to look again. */
  publishDueNamedLists(now) {
    return publishLists(this, {
      what: 'named list', rowKey: metaKey, objectKey: namedListKey, skip: meta => !namedListKind(meta.id),
      publish: async meta => publishNamedList(this.env, { id: meta.id, ver: meta.ver, body: meta.deleted_at ? null : await this.storage.get(bodyKey(meta.id)), deleted: !!meta.deleted_at }, now)
    }, now);
  }
}

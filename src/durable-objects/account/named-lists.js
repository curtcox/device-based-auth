import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { charge } from '../ledger.js';
import { price } from '../../utils/pricing.js';
import { RECORD_RETENTION_MS } from './shared.js';
import { credentialState } from './credentials.js';
import { PUBLISH_INTERVAL_MS, REPUBLISH_AFTER_MS, ADDRESS_LIST_LIFETIME_S, extensionDays } from '../../services/address-lists.js';
import { NAMED_LIST_KINDS, NAMED_LIST_LIMITS, namedListKind, namedListUri, namedListKey, namedListUnits, isNarrowingChange, publishNamedList } from '../../services/named-lists.js';
import { DAY, MINUTE } from '../../utils/time.js';

/** A kind of list as codes and audit entries name it: area_list, hours_list, role. */
const listName = kind => kind === 'role' ? 'role' : `${kind}_list`;
const metaKey = id => `nl:${id}`;
const bodyKey = id => `nlb:${id}`;
// A deleted list's tombstone outlives every copy a verifier could still hold; then it is removed.
const PURGE_AFTER_MS = ADDRESS_LIST_LIFETIME_S * 1000 + DAY;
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

/**
 * What a create or replace costs: the address-list prices (task D17), one `address_list` per
 * started 16 KiB of body, and one `address_list_day` for each day it extends the prepaid life.
 */
export function namedListPrice(body, paidUntil, now) {
  const units = namedListUnits(body);
  const days = extensionDays(Math.max(paidUntil || 0, now), now + RECORD_RETENTION_MS);
  return { units, days, amount: units * price('address_list') + days * price('address_list_day') };
}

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
      const used_by = [...(await tx.list({ prefix: 'cred:' })).values()].filter(c => credentialState(c, now) === 'active' && c.grants?.some(g => names(g, id))).map(c => ({ cid: c.cid, device_id: c.device_id, aud: c.aud, exp: c.exp }));
      return { ...this.visibleNamedList(meta), ...(await tx.get(bodyKey(id))), used_by };
    });
  }

  /** Publish now, unless the list was published in the last minute (then from the alarm). */
  async publishNamedAt(tx, meta, now) {
    meta.publish_due = meta.published_at && meta.published_at > now - PUBLISH_INTERVAL_MS ? meta.published_at + PUBLISH_INTERVAL_MS : now;
    if (meta.publish_due > now) await this.scheduleWake(tx, meta.publish_due);
  }

  async op_create_named_list({ kind, input }, now) {
    const meta = await this.tx(async tx => {
      const live = [...(await tx.list({ prefix: 'nl:' })).values()].filter(m => !m.deleted_at && m.kind === kind).length;
      assert(live < NAMED_LIST_LIMITS.perAccount, `too_many_${listName(kind)}s`, `An account can have up to ${NAMED_LIST_LIMITS.perAccount} ${NAMED_LIST_KINDS[kind].label}s; delete one first`, 409);
      const id = randomId(NAMED_LIST_KINDS[kind].prefix, 26);
      const cost = namedListPrice(input.body, 0, now);
      await charge(tx, { kind: 'address_list', amount: cost.amount, detail: { list: id, units: cost.units, days: cost.days } }, now);
      const created = { id, kind, name: input.name, ver: 1, created_at: now, updated_at: now, published_at: null, paid_until: now + RECORD_RETENTION_MS, cost_microdollars: cost.amount };
      await tx.put(bodyKey(id), input.body);
      await this.publishNamedAt(tx, created, now);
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
  async op_replace_named_list({ id, kind, input, narrow_only = false }, now) {
    return this.changeNamedList({ id, kind, name: input.name, narrow_only, change: () => input.body }, now);
  }

  /**
   * Put `change(body)` in place of a list's body, charged and published like any replace.
   * A change that answers null changes nothing and costs nothing.
   */
  async changeNamedList({ id, kind, name, narrow_only = false, change }, now) {
    const cost = await this.tx(async tx => {
      const meta = await this.liveNamedList(tx, id, kind);
      const before = await tx.get(bodyKey(id));
      const body = change(before);
      if (!body) return 0;
      const narrowing = isNarrowingChange(kind, before, body);
      assert(!narrow_only || narrowing, 'needs_recent_sign_in', 'This change may widen the list', 403);
      const priced = namedListPrice(body, meta.paid_until, now);
      await charge(tx, { kind: 'address_list', amount: priced.amount, detail: { list: id, units: priced.units, days: priced.days } }, now);
      Object.assign(meta, { ...(name ? { name } : {}), ver: meta.ver + 1, updated_at: now, paid_until: Math.max(meta.paid_until, now + RECORD_RETENTION_MS) });
      await tx.put(bodyKey(id), body);
      await this.publishNamedAt(tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, `${listName(kind)}.replaced`, { id, ver: meta.ver, narrowing });
      return priced.amount;
    });
    await this.publishDueNamedLists(now);
    return { ...this.visibleNamedList(await this.storage.get(metaKey(id))), cost_microdollars: cost };
  }

  /** Delete: a signed tombstone replaces the list, so every grant naming it stops matching. */
  async op_delete_named_list({ id, kind }, now) {
    await this.tx(async tx => {
      const meta = await this.liveNamedList(tx, id, kind);
      await tx.delete(bodyKey(id));
      Object.assign(meta, { ver: meta.ver + 1, deleted_at: now, updated_at: now });
      await this.publishNamedAt(tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, `${listName(kind)}.deleted`, { id });
    });
    await this.publishDueNamedLists(now);
    return { id, deleted: true };
  }

  /** Publish what is due, re-sign what is getting old, purge long-deleted lists; when to look again. One at a time. */
  publishDueNamedLists(now) {
    const run = (this.namedListPublishing || Promise.resolve()).catch(() => {}).then(() => this.publishDueNamedListsNow(now));
    this.namedListPublishing = run;
    return run;
  }

  async publishDueNamedListsNow(now) {
    let next = null;
    const later = at => { next = Math.min(next ?? Infinity, at); };
    for (let meta of (await this.storage.list({ prefix: 'nl:' })).values()) {
      if (!namedListKind(meta.id)) continue;
      if (meta.deleted_at && meta.publish_due === null && meta.deleted_at + PURGE_AFTER_MS <= now) {
        await this.env.STATUS_BUCKET.delete(namedListKey(meta.id));
        await this.storage.delete(metaKey(meta.id));
        continue;
      }
      const resign = !meta.deleted_at && meta.published_at !== null && meta.published_at <= now - REPUBLISH_AFTER_MS && meta.paid_until > now;
      if ((meta.publish_due !== null && meta.publish_due <= now) || resign) {
        try {
          const body = meta.deleted_at ? null : await this.storage.get(bodyKey(meta.id));
          await publishNamedList(this.env, { id: meta.id, ver: meta.ver, body, deleted: !!meta.deleted_at }, now);
        } catch (error) {
          console.error('named list publish failed', meta.id, error?.message);
          later(now + MINUTE);
          continue;
        }
        meta = await this.tx(async tx => {
          const current = await tx.get(metaKey(meta.id));
          if (!current) return meta;
          current.published_at = now;
          if (current.ver === meta.ver) current.publish_due = null;
          await tx.put(metaKey(meta.id), current);
          return current;
        });
      }
      if (meta.publish_due !== null) later(Math.max(meta.publish_due, now + 1000));
      else if (meta.deleted_at) later(meta.deleted_at + PURGE_AFTER_MS);
      else if (meta.paid_until > meta.published_at + REPUBLISH_AFTER_MS) later(meta.published_at + REPUBLISH_AFTER_MS);
    }
    if (next !== null) await this.alarmBy(next);
    return next;
  }
}

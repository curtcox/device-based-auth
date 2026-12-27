import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { randomId } from '../../utils/ids.js';
import { RECORD_RETENTION_MS } from './shared.js';
import { alreadyMade, chargeList, credentialsNaming, listPrice, madeBy, publishLists, schedulePublish } from './published-lists.js';
import { signInListIds } from './sign-in-rules.js';
import { ADDRESS_LIST_LIMITS, addressListUri, addressListKey, addressListUnits, publishAddressList, readAddressList } from '../../services/address-lists.js';

const metaKey = id => `adl:${id}`;
const chunkKey = (id, n) => `adlc:${id}:${String(n).padStart(2, '0')}`;

/** What a create or replace costs (task D17, proposed), by started 1,000 ranges. */
const addressListPrice = (count, paidUntil, now) => listPrice(addressListUnits(count), paidUntil, now);

/**
 * Issuance, before the transaction: the lists the grants name that are not this account's own
 * must be live audience lists (plan §4: published copy and registry entry), and may be named only
 * in a grant whose every action is in that audience's namespace, by a credential for that
 * audience (400 audience_list_scope). Returns the ids it accepted; checkListsForIssue requires
 * every other list to be the account's own.
 */
export async function checkAudienceListsForIssue(env, storage, record, now) {
  const accepted = new Set();
  for (const [i, grant] of record.grants.entries()) {
    for (const l of grant?.net?.client?.addresses?.lists || []) {
      if (await storage.get(metaKey(l.id))) continue;
      const list = await readAddressList(env, l.id, now);
      // The published copy lags a delete by up to a minute (publishing is debounced); the
      // audience's registry entry drops the list at once, so it decides whether the list is live.
      const listed = list?.audience && (await rpc(env.REGISTRY, 'global', 'get', { name: list.audience }).catch(() => null))?.address_lists?.some(x => x.id === l.id);
      assert(listed, 'unknown_address_list', `grants[${i}]: address list ${l.id} is neither one of this account's lists nor a live audience list`, 400);
      const actions = Array.isArray(grant.actions) ? grant.actions : [];
      assert(actions.length > 0 && actions.every(a => typeof a === 'string' && a.startsWith(`${list.namespace}:`)) && (record.aud || []).includes(list.audience), 'audience_list_scope',
        `grants[${i}]: address list ${l.id} belongs to ${list.audience}, so it may only be named in a grant whose actions are all ${list.namespace}:… on a credential for ${list.audience}`, 400, { audience: list.audience });
      accepted.add(l.id);
    }
  }
  return accepted;
}

/** Issuance, in the transaction: every other list must be one of this account's live lists. */
export async function checkListsForIssue(tx, grants, now, audienceLists = new Set()) {
  for (const [i, grant] of grants.entries()) {
    for (const l of grant?.net?.client?.addresses?.lists || []) {
      if (audienceLists.has(l.id)) continue;
      const meta = await tx.get(metaKey(l.id));
      assert(meta && !meta.deleted_at && meta.paid_until > now, 'unknown_address_list', `grants[${i}]: address list ${l.id} is not one of this account's lists (GET /api/v1/address-lists lists them)`, 400);
    }
  }
}

/**
 * Named address lists (task B10 N3): the account's lists, their entries in chunks of 1,000, and
 * their publishing to R2. Mixed into AccountDO (account-do.js): `this` is the account's object.
 */
export class AccountAddressLists {
  visibleList(meta) {
    return { id: meta.id, name: meta.name, uri: addressListUri(this.env, meta.id), count: meta.count, ver: meta.ver, created_at: meta.created_at, updated_at: meta.updated_at, published_at: meta.published_at ?? null, published_until: meta.paid_until, audience: meta.audience ?? null, ...(meta.namespace ? { namespace: meta.namespace } : {}) };
  }

  async loadCidrs(tx, meta) {
    const rows = await tx.list({ prefix: `adlc:${meta.id}:` });
    return [...rows.values()].flat();
  }

  async liveList(tx, id) {
    const meta = await tx.get(metaKey(id));
    assert(meta && !meta.deleted_at, 'not_found', 'Address list not found', 404);
    return meta;
  }

  async op_list_address_lists() {
    const rows = await this.storage.list({ prefix: 'adl:' });
    return { items: [...rows.values()].filter(m => !m.deleted_at).map(m => this.visibleList(m)) };
  }

  /** The list with its entries, and the live credentials naming it (to show before a change or delete). */
  async op_get_address_list({ id }, now) {
    return this.tx(async tx => {
      const meta = await this.liveList(tx, id);
      const used_by = await credentialsNaming(tx, g => g?.net?.client?.addresses?.lists?.some(l => l?.id === id), now);
      return { ...this.visibleList(meta), cidrs: await this.loadCidrs(tx, meta), used_by };
    });
  }

  /** Store the entries, replacing any earlier chunks. */
  async writeChunks(tx, meta, cidrs, before = 0) {
    const chunks = Math.ceil(cidrs.length / ADDRESS_LIST_LIMITS.chunk);
    for (let n = 0; n < chunks; n++) await tx.put(chunkKey(meta.id, n), cidrs.slice(n * ADDRESS_LIST_LIMITS.chunk, (n + 1) * ADDRESS_LIST_LIMITS.chunk));
    for (let n = chunks; n < before; n++) await tx.delete(chunkKey(meta.id, n));
    meta.chunks = chunks;
  }

  async op_create_address_list({ input, audience }, now) {
    const meta = await this.tx(async tx => {
      const live = [...(await tx.list({ prefix: 'adl:' })).values()].filter(m => !m.deleted_at).length;
      assert(live < ADDRESS_LIST_LIMITS.perAccount, 'too_many_address_lists', `An account can have up to ${ADDRESS_LIST_LIMITS.perAccount} address lists; delete one first`, 409);
      const id = randomId('adl', 26); // 130 random bits
      const cost = addressListPrice(input.cidrs.length, 0, now);
      await chargeList(tx, id, cost, now);
      const created = { id, name: input.name, ...(audience ? { audience: audience.name, namespace: audience.namespace } : {}), ver: 1, count: input.cidrs.length, created_at: now, updated_at: now, published_at: null, paid_until: now + RECORD_RETENTION_MS, cost_microdollars: cost.amount };
      await this.writeChunks(tx, created, input.cidrs);
      await schedulePublish(this, tx, created, now);
      await tx.put(metaKey(id), created);
      await this.audit(tx, now, 'address_list.created', { id, count: created.count, ...(audience ? { audience: audience.name } : {}) });
      return created;
    });
    await this.publishDueLists(now);
    return { ...this.visibleList(await this.storage.get(metaKey(meta.id))), cost_microdollars: meta.cost_microdollars };
  }

  /**
   * What a create (no id) or a replace of list `id` with `count` ranges would cost now: the dry
   * run's quote (?dry_run=1 on POST/PUT /api/v1/address-lists). Charges and changes nothing.
   */
  async op_address_list_quote({ id, count }, now) {
    const paidUntil = id === undefined ? 0 : (await this.tx(tx => this.replaceableList(tx, id))).paid_until;
    return { price_microdollars: addressListPrice(count, paidUntil, now).amount };
  }

  /**
   * Widening a list a sign-in rule names would loosen that rule without its sign-in gates: take it
   * out of the rule first (that tightens), change it, then name it again (which waits).
   */
  async replaceableList(tx, id) {
    const meta = await this.liveList(tx, id);
    assert(!signInListIds(await tx.get('signin_gates')).has(id), 'address_list_in_sign_in_rule', 'A sign-in network rule names this list: remove it from the rule before changing it, then name it again', 409);
    return meta;
  }

  /** Replace the entries (and the name, if sent). Widening a list widens every grant naming it. */
  async op_replace_address_list({ id, input, approved = null }, now) {
    const cost = await this.tx(async tx => {
      if (approved && alreadyMade(await this.liveList(tx, id), approved)) return 0;
      const meta = await this.replaceableList(tx, id);
      const priced = addressListPrice(input.cidrs.length, meta.paid_until, now);
      await chargeList(tx, id, priced, now);
      const before = meta.count;
      Object.assign(meta, { ...madeBy(approved), ...(input.name ? { name: input.name } : {}), ver: meta.ver + 1, count: input.cidrs.length, updated_at: now, paid_until: Math.max(meta.paid_until, now + RECORD_RETENTION_MS) });
      await this.writeChunks(tx, meta, input.cidrs, meta.chunks);
      await schedulePublish(this, tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, 'address_list.replaced', { id, ver: meta.ver, count_before: before, count: meta.count });
      return priced.amount;
    });
    await this.publishDueLists(now);
    return { ...this.visibleList(await this.storage.get(metaKey(id))), cost_microdollars: cost };
  }

  /** Delete: a signed tombstone replaces the list, so every grant naming it stops matching. */
  async op_delete_address_list({ id, approved = null }, now) {
    const audience = await this.tx(async tx => {
      const found = await tx.get(metaKey(id));
      if (alreadyMade(found, approved)) return found.audience ?? null;
      const meta = await this.liveList(tx, id);
      for (let n = 0; n < (meta.chunks || 0); n++) await tx.delete(chunkKey(id, n));
      Object.assign(meta, { ...madeBy(approved), ver: meta.ver + 1, count: 0, chunks: 0, deleted_at: now, updated_at: now });
      await schedulePublish(this, tx, meta, now);
      await tx.put(metaKey(id), meta);
      await this.audit(tx, now, 'address_list.deleted', { id });
      return meta.audience ?? null;
    });
    await this.publishDueLists(now);
    return { id, deleted: true, audience };
  }

  /** Publish what is due, re-sign what is getting old, purge long-deleted lists; when to look again. */
  publishDueLists(now) {
    return publishLists(this, {
      what: 'address list', rowKey: metaKey, objectKey: addressListKey,
      publish: async meta => publishAddressList(this.env, { id: meta.id, ver: meta.ver, cidrs: meta.deleted_at ? [] : await this.loadCidrs(this.storage, meta), deleted: !!meta.deleted_at, audience: meta.audience, namespace: meta.namespace }, now)
    }, now);
  }
}

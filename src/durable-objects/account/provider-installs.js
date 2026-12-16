/**
 * Account-level index of operator-app provider installations (task B17 VX3) and billing for
 * `provider_token` / `provider_proxy` calls. Mixed into AccountDO (account-do.js).
 */
import { assert } from '../../utils/errors.js';
import { charge, readBalance, settleBy, money } from '../ledger.js';
import { localFunds, leaseShort, tallyAccount, reservationIds } from '../tally.js';
import { randomId } from '../../utils/ids.js';
import { HOLD_STALE_MS } from './operator-payer.js';
import { scheduleCompaction } from './shared.js';

export const MAX_PROVIDER_INSTALLS = 25;
/** Operations that may hold money while a vendor is called (src/providers/platform/hold.js). */
const HOLD_KINDS = new Set(['provider_token', 'provider_proxy', 'provider_import', 'trust_change']);
const HOLD_PREFIX = 'pvh';
/** What a hold is for and when it was made, kept in its id so that it needs no row of its own. */
const parseHold = id => { const [prefix, kind, at] = String(id).split(':'); return prefix === HOLD_PREFIX && HOLD_KINDS.has(kind) ? { kind, at: Number(at) } : null; };
const installKey = (provider, instance, id) => `pinst:${provider}:${instance}:${id}`;

export class AccountProviderInstalls {
  /** Link a verified provider installation to this account. */
  async op_provider_install_put({ provider, instance, id, target, account_kind }, now) {
    return this.tx(async tx => {
      const key = installKey(provider, instance, id);
      const existing = await tx.get(key);
      if (!existing) {
        const current = await tx.list({ prefix: `pinst:${provider}:` });
        assert(current.size < MAX_PROVIDER_INSTALLS, 'too_many_installations', `An account can link at most ${MAX_PROVIDER_INSTALLS} ${provider} installations`, 409);
      }
      const row = {
        provider,
        instance,
        id: String(id),
        target: target ?? existing?.target ?? null,
        account_kind: account_kind ?? existing?.account_kind ?? 'user',
        linked_at: existing?.linked_at ?? now,
        updated_at: now
      };
      await tx.put(key, row);
      await this.audit(tx, now, 'provider.installation_linked', { provider, instance, installation_id: String(id), target: row.target });
      await scheduleCompaction(tx, now);
      return row;
    });
  }

  /** List this account's linked installations for one provider (or all). */
  async op_provider_install_list({ provider } = {}) {
    const prefix = provider ? `pinst:${provider}:` : 'pinst:';
    const items = [...(await this.storage.list({ prefix })).values()];
    return { items };
  }

  /** Remove an installation link from this account. */
  async op_provider_install_delete({ provider, instance, id }, now) {
    return this.tx(async tx => {
      const key = installKey(provider, instance, id);
      const existing = await tx.get(key);
      if (!existing) return { deleted: false };
      await tx.delete(key);
      await this.audit(tx, now, 'provider.installation_unlinked', { provider, instance, installation_id: String(id) });
      return { deleted: true, id: String(id) };
    });
  }

  /**
   * Reserve the most a billable vendor call can cost before it is made (PRINCIPLES.md §4.1.3), so
   * calls made at the same time cannot all pass on the same money and leave one done but refused.
   * Returns the account's linked installations for that provider too, so the handler needs no extra
   * DO round trip. The hold lives in the lease state alone: one row write, no row of its own.
   */
  async op_provider_hold({ provider, kind, amount }, now) {
    money(amount);
    assert(HOLD_KINDS.has(kind), 'invalid_request', 'Unknown provider operation');
    const hold_id = await this.tx(async tx => {
      await this.settleStaleProviderHolds(tx, now);
      const account = await tallyAccount(tx);
      const id = `${HOLD_PREFIX}:${kind}:${now}:${randomId('h', 8)}`;
      const held = account ? await localFunds(tx, now).reserve(account, amount, { id }) : { ok: false };
      if (!held.ok) throw leaseShort(account, amount);
      return id;
    });
    const items = [...(await this.storage.list({ prefix: `pinst:${provider}:` })).values()];
    return { hold_id, installations: items };
  }

  /** Charge what a held vendor call cost (at most the hold) into the daily aggregate, and free the rest. */
  async op_provider_settle({ hold_id, amount, detail }, now) {
    money(amount);
    assert(parseHold(hold_id), 'invalid_request', 'Unknown hold');
    return this.tx(tx => this.settleProviderHold(tx, hold_id, amount, detail, now));
  }

  /** Free a hold whose vendor call was not made or is not charged. */
  async op_provider_release({ hold_id }, now) {
    assert(parseHold(hold_id), 'invalid_request', 'Unknown hold');
    return this.tx(async tx => ({ released: (await localFunds(tx, now).release({ id: hold_id, account: await tallyAccount(tx) })).ok }));
  }

  /** `amount` null charges the whole hold. A hold already settled charges nothing more. */
  async settleProviderHold(tx, id, amount, detail, now) {
    const account = await tallyAccount(tx);
    const before = await readBalance(tx, now, { flush: false });
    const held = (await reservationIds(tx, account))[id];
    if (held === undefined) return { charged: 0, balance_microdollars: before.balance_microdollars };
    const charged = Math.min(amount ?? held, held);
    const committed = await localFunds(tx, now).commit({ id, account }, charged);
    await settleBy(tx, before.meter, committed);
    return charge(tx, { kind: parseHold(id).kind, amount: charged, aggregate: true, metered: true, detail }, now);
  }

  /**
   * A hold nobody settled (the Worker stopped during the vendor call) is charged in full once it is
   * older than any call may run, as operator-paid calls are: the vendor may have done the work.
   * Runs with the next hold and with every alarm; a hold sets no alarm of its own, which would cost
   * every call a row write for something that almost never happens.
   */
  async settleStaleProviderHolds(tx, now) {
    const account = await tallyAccount(tx);
    if (!account) return;
    for (const id of Object.keys(await reservationIds(tx, account))) {
      const hold = parseHold(id);
      if (hold && hold.at + HOLD_STALE_MS <= now) await this.settleProviderHold(tx, id, null, undefined, now);
    }
  }

  /** Charge background vendor work (deliveries, renewals, syncs), before it is done, into the daily aggregate. */
  async op_provider_charge({ id, kind, amount, detail }, now) {
    return this.tx(tx => charge(tx, { id, kind, amount, detail, aggregate: true }, now));
  }
}

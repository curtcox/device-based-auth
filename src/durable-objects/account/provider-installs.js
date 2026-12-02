/**
 * Account-level index of operator-app provider installations (STATUS B17 VX3) and billing for
 * `provider_token` / `provider_proxy` calls. Mixed into AccountDO (account-do.js).
 */
import { assert } from '../../utils/errors.js';
import { charge, readBalance } from '../ledger.js';
import { scheduleCompaction } from './shared.js';

export const MAX_PROVIDER_INSTALLS = 25;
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
   * Check funds before doing billable VX3 work (reserve pattern without writing a row before the
   * vendor call), returning the account's linked installations for that provider so the handler
   * needs no extra DO round trip.
   */
  async op_provider_preflight({ provider, amount }, now) {
    const state = await readBalance(this.storage, now, { flush: false });
    assert(state.balance_microdollars >= amount, 'insufficient_balance', 'Insufficient balance', 402, { needed_microdollars: amount - state.balance_microdollars, price_microdollars: amount });
    const items = [...(await this.storage.list({ prefix: `pinst:${provider}:` })).values()];
    return { balance_microdollars: state.balance_microdollars, installations: items };
  }

  /** Charge a VX3 operation (`provider_token` or `provider_proxy`) into the daily aggregate. */
  async op_provider_charge({ id, kind, amount, detail }, now) {
    return this.tx(tx => charge(tx, { id, kind, amount, detail, aggregate: true }, now));
  }
}

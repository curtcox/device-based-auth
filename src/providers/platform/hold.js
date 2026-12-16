/**
 * Money for one vendor call made while its caller waits (PRINCIPLES.md §4.1.3): the most it can
 * cost is held on the account before the vendor is asked, then charged or freed. Without the hold,
 * calls made at the same time could all pass a balance check, all take effect at the vendor, and
 * some then be refused as unpaid.
 */
import { rpc } from '../../utils/rpc.js';

/**
 * Hold `amount` µ$, run the call, and free the hold if it did not charge.
 * @param {object} env
 * @param {string} account
 * @param {{ provider: string, kind: string, amount: number }} hold `kind` is the operation charged
 * @param {(held: { installations: object[], charge: (amount: number, detail?: object) => Promise<{ charged: number, balance_microdollars: number }> }) => Promise<T>} run
 *   `charge` settles the hold, once, for at most `amount`
 * @returns {Promise<T>}
 * @template T
 */
export async function withProviderHold(env, account, { provider, kind, amount }, run) {
  const { hold_id, installations } = await rpc(env.ACCOUNTS, account, 'provider-hold', { provider, kind, amount });
  let settling = false;
  const charge = (actual, detail) => {
    // From here the hold is never freed: if this settlement is lost, the stale sweep charges it.
    settling = true;
    return rpc(env.ACCOUNTS, account, 'provider-settle', { hold_id, amount: actual, detail });
  };
  try { return await run({ installations, charge }); }
  finally { if (!settling) await rpc(env.ACCOUNTS, account, 'provider-release', { hold_id }).catch(() => {}); }
}

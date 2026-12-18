import { assert } from '../../utils/errors.js';

/**
 * Issuance, in the transaction: every area list (`where.lists`) and hours list (`when.lists`) a
 * grant names must be one of this account's live lists (todo/named_area_lists.md). The account
 * has none until the lists API arrives (NL3), so for now every named list is refused.
 */
export async function checkNamedListsForIssue(tx, grants, now) {
  for (const [i, grant] of grants.entries()) {
    for (const [refs, kind] of [[grant?.where?.lists, 'area'], [grant?.when?.lists, 'hours']]) {
      for (const l of refs || []) {
        const meta = await tx.get(`nl:${l.id}`);
        assert(meta && !meta.deleted_at && meta.paid_until > now, `unknown_${kind}_list`, `grants[${i}]: ${kind} list ${l.id} is not one of this account's lists`, 400);
      }
    }
  }
}

import { acceptsGrantor, grantorAccounts } from '../../packages/verify/src/grantors.js';
import { assert } from '../utils/errors.js';

/**
 * Refuse audiences whose owner lets only some accounts issue credentials naming them
 * (grantable_by, spec/grantors.md). Naming the audience at all is refused, not only its actions: a
 * site may accept any credential naming it to identify the account.
 */
export function checkGrantors(records, account) {
  for (const record of records) {
    assert(acceptsGrantor(record, account), 'grantor_not_accepted', `${record.name} accepts credentials only from accounts its owner chose; ask its owner to issue this device a credential (spec/grantors.md)`, 403, { audience: record.name });
  }
}

/**
 * The accounts every one of these audiences accepts, or null when any account will do. Their
 * records are public, so an approval page may say so before anyone signs in.
 */
export function acceptedAccounts(records) {
  const lists = records.map(grantorAccounts).filter(Boolean);
  return lists.length ? lists.reduce((all, list) => all.filter(account => list.includes(account))) : null;
}

/** What approving still needs when some of these audiences do not accept `account`, or null. */
export function grantorNeed(records, account) {
  const sites = records.filter(record => !acceptsGrantor(record, account)).map(record => record.name);
  return sites.length ? { need: 'grantor', sites, accounts: acceptedAccounts(records) } : null;
}

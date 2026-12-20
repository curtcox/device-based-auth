import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';

/**
 * Optional owner links (spec/home-links.md, todo/device_principals.md DP1). A device that enrolls
 * with a current credential from some account, and asks to (`link_home`), gets a credential that
 * names that account as its home: `home: { acct, name }`. Nothing requires it: a device without a
 * link is fully usable, and its home account's rules do not reach it.
 */

/** The home a new credential names, or null: never the issuing account itself. */
export function homeLink(lineage, account) {
  if (!lineage?.home || lineage.acct === account) return null;
  return { acct: lineage.acct, name: lineage.name ?? null };
}

/** Every action a credential's grants name. */
export const grantActions = grants => [...new Set(grants.flatMap(g => g.actions))];

/** Refuse, before anything is charged, a credential the device's home rules forbid. */
export async function checkHomeRules(env, home, { dk, aud, grants }) {
  await rpc(env.ACCOUNTS, home.acct, 'home-check', { dk, aud, actions: grantActions(grants) });
}

/**
 * Add a just-issued credential to its home account's held list. When the home rules tightened
 * in between, the credential is revoked at once and the issuance refused.
 */
export async function recordHeld(env, home, { account, cid, dk, aud, grants, exp }) {
  const { refused } = await rpc(env.ACCOUNTS, home.acct, 'held-add', { acct: account, cid, dk, name: home.name, aud, actions: grantActions(grants), exp });
  if (!refused) return;
  await rpc(env.ACCOUNTS, account, 'revoke', { cid, reason: 'refused by the device\'s home account' });
  assert(false, 'home_rule_refused', 'This device\'s home account changed its rules while the credential was issued; it was revoked (spec/home-links.md)', 403, { dk });
}

/** Before a linked credential is renewed: the home rules are checked again and its expiry noted. */
export async function renewHeld(env, home, { account, cid, dk, aud, grants, exp }) {
  await rpc(env.ACCOUNTS, home.acct, 'held-update', { acct: account, cid, dk, aud, actions: grantActions(grants), exp });
}

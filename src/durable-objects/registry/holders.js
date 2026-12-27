/**
 * RegistryDO's one-account indexes: things only one account may hold (a recovery email address, a
 * linked vendor identity, a trusted assertion issuer, a workload trust policy id), and which
 * rosters know an identity. Each operation is `(tx, args, now) => result`.
 */
import { assert } from '../../utils/errors.js';

const OK = { ok: true };
const MAX_ROSTERS = 200;
const MAX_IDENTITIES = 1000;

const holderOf = async (tx, key) => ({ account: (await tx.get(key)) ?? null });

/** Give `key` to `account` unless another holds it: was it new? */
async function claim(tx, key, account, refuse) {
  const holder = await tx.get(key);
  if (holder && holder !== account) refuse();
  if (!holder) await tx.put(key, account);
  return !holder;
}

/** Let go of `key`, if this account holds it. */
async function release(tx, key, account) {
  if ((await tx.get(key)) === account) await tx.delete(key);
  return OK;
}

export const HOLDER_OPERATIONS = {
  // Verified email addresses (by SHA-256 of the lower-cased address) to the one account that may
  // be recovered by email there (done/clerk_free_accounts.md §3.5).
  'email-get': (tx, { hash }) => holderOf(tx, `email:${hash}`),
  async 'email-claim'(tx, { hash, account }) {
    await claim(tx, `email:${hash}`, account, () => assert(false, 'email_in_use', 'Another account already uses this address for recovery', 409));
    return OK;
  },
  'email-release': (tx, { hash, account }) => release(tx, `email:${hash}`, account),

  // Workload trust policy ids to the account that owns them (task B17 VX5), so the public
  // exchange finds a policy from its id alone.
  async 'trust-policy-index'(tx, { id, account }) {
    assert(!(await tx.get(`wtp:${id}`)), 'policy_exists', 'Trust policy id already in use', 409);
    await tx.put(`wtp:${id}`, account);
    return OK;
  },
  async 'trust-policy-account'(tx, { id }) {
    const account = await tx.get(`wtp:${id}`);
    assert(account, 'unknown_policy', 'No such trust policy', 404);
    return { account };
  },
  'trust-policy-unindex': (tx, { id, account }) => release(tx, `wtp:${id}`, account),

  // EMA assertion issuers to their one account (task B17 VX6, AN10).
  'assertion-issuer-claim': async (tx, { issuer, account }) => ({
    created: await claim(tx, `asi:${issuer}`, account, () => assert(false, 'issuer_registered_elsewhere', 'Another devicebasedauth.org account already trusts this issuer', 409))
  }),
  'assertion-issuer-account': (tx, { issuer }) => holderOf(tx, `asi:${issuer}`),
  async 'assertion-issuer-release'(tx, { issuers, account }) { for (const issuer of issuers) await release(tx, `asi:${issuer}`, account); return OK; },

  // Linked vendor identities to their one account (task B17 VX7).
  'identity-claim': async (tx, { key, account }) => ({
    created: await claim(tx, `idn:${key}`, account, () => assert(false, 'identity_linked_elsewhere', 'This vendor account is linked to another devicebasedauth.org account; unlink it there first', 409))
  }),
  'identity-account': (tx, { key }) => holderOf(tx, `idn:${key}`),
  /** Many identities at once (a group gate's eligible approvers): { accounts: { key: account } }. */
  async 'identity-accounts'(tx, { keys }) {
    assert(Array.isArray(keys) && keys.length <= MAX_IDENTITIES, 'invalid_request', `keys must list at most ${MAX_IDENTITIES} identities`, 500);
    const accounts = {};
    for (const key of keys) { const account = await tx.get(`idn:${key}`); if (account) accounts[key] = account; }
    return { accounts };
  },
  'identity-release': (tx, { key, account }) => release(tx, `idn:${key}`, account),

  // Identity → the rosters (RosterDO names) holding a fact about it, to seed a later link.
  'identity-rosters': async (tx, { key }) => ({ rosters: (await tx.get(`idr:${key}`)) ?? [] }),
  async 'identity-roster-add'(tx, { key, roster }) {
    const rosters = (await tx.get(`idr:${key}`)) ?? [];
    if (!rosters.includes(roster) && rosters.length < MAX_ROSTERS) await tx.put(`idr:${key}`, [...rosters, roster]);
    return OK;
  },
  async 'identity-roster-remove'(tx, { key, roster }) {
    const rosters = ((await tx.get(`idr:${key}`)) ?? []).filter(r => r !== roster);
    if (rosters.length) await tx.put(`idr:${key}`, rosters); else await tx.delete(`idr:${key}`);
    return OK;
  }
};

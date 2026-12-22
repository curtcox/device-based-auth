/**
 * Linked identities (task B17 VX7): validation, the registry claim that keeps one vendor identity
 * on at most one DBA account, and link/unlink across the registry and the account object. Vendor
 * sign-in adapters (identity-signin.js: GitHub, Entra, Google; Claude and ChatGPT later) call
 * linkIdentity once the vendor has proven the identity; a Clerk sign-in through a vendor never links by itself.
 */
import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { cleanIdentity, identityIndexKey } from './identity-key.js';
import { seedMemberships } from './rosters.js';

/**
 * Link a vendor-proven identity to an account. Refuses (409 identity_linked_elsewhere) an identity
 * linked to another account: moving it needs an unlink there first, which notifies that owner.
 */
export async function linkIdentity(env, account, input) {
  const identity = cleanIdentity(input);
  const key = identityIndexKey(identity);
  const claim = await rpc(env.REGISTRY, 'global', 'identity-claim', { key, account });
  let linked;
  try { linked = await rpc(env.ACCOUNTS, account, 'link-identity', { identity, key }); }
  catch (error) {
    if (claim.created) await rpc(env.REGISTRY, 'global', 'identity-release', { key, account });
    throw error;
  }
  // Rosters that already know this identity give the account its membership records now.
  if (linked.created) await seedMemberships(env, account, key);
  return linked;
}

/** Unlink one of an account's identities and release its index entry. */
export async function unlinkIdentity(env, account, id) {
  const { key, ...result } = await rpc(env.ACCOUNTS, account, 'unlink-identity', { id });
  await rpc(env.REGISTRY, 'global', 'identity-release', { key, account });
  return result;
}

/**
 * The `sub_<provider>` claims for a credential whose grants ask for these providers (spec
 * credential.md §3b), from the account's linked identities: { claims, ids }. Each provider needs
 * exactly one linked identity; none is 409 identity_not_linked, several 409 identity_ambiguous
 * (the owner unlinks the one the site should not see).
 */
export async function subjectClaimsFor(env, account, providers) {
  const { items } = await rpc(env.ACCOUNTS, account, 'list-identities');
  const claims = {}; const ids = [];
  for (const provider of providers) {
    const linked = items.filter(i => i.provider === provider);
    assert(linked.length, 'identity_not_linked', `A grant asks to show the site your ${provider} identity, but none is linked to this account`, 409, { provider });
    assert(linked.length === 1, 'identity_ambiguous', `A grant asks to show the site your ${provider} identity, but ${linked.length} are linked; unlink the others first`, 409, { provider });
    const [i] = linked;
    claims[`sub_${provider}`] = { instance: i.instance, id: i.subject, ...i.display };
    ids.push(i.id);
  }
  return { claims, ids };
}

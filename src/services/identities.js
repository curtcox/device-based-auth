/**
 * Linked identities (STATUS B17 VX7): validation, the registry claim that keeps one vendor identity
 * on at most one DBA account, and link/unlink across the registry and the account object. Vendor
 * sign-in adapters (identity-signin.js: GitHub, Entra, Google; Claude and ChatGPT later) call
 * linkIdentity once the vendor has proven the identity; a Clerk sign-in through a vendor never links by itself.
 */
import { assert, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { seedMemberships } from './rosters.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@<>"\p{Cc}]{1,64}@[A-Za-z0-9.-]{1,189}$/u;

/**
 * Per provider (the VX1 registry ids): what names the vendor instance, the immutable subject id,
 * and the display members kept to show. `requirement` is the grant `require` member it satisfies.
 */
export const IDENTITY_PROVIDERS = Object.freeze({
  github: { instance: /^[a-z0-9.-]{1,253}$/, defaultInstance: 'github.com', subject: /^[1-9][0-9]{0,19}$/, display: { login: /^[A-Za-z0-9-]{1,39}$/ }, requirement: 'github' },
  microsoft: { instance: UUID, subject: UUID, display: { upn: EMAIL, email: EMAIL }, requirement: 'entra' },
  google: { instance: /^accounts\.google\.com$/, defaultInstance: 'accounts.google.com', subject: /^[0-9]{1,255}$/, display: { email: EMAIL }, requirement: 'google' },
  anthropic: { instance: /^claude\.ai$/, defaultInstance: 'claude.ai', subject: /^[A-Za-z0-9_-]{1,100}$/, display: { email: EMAIL }, requirement: 'claude_org' },
  openai: { instance: /^chatgpt\.com$/, defaultInstance: 'chatgpt.com', subject: /^[A-Za-z0-9_|-]{1,100}$/, display: { email: EMAIL }, requirement: 'openai_org' }
});

/** Validate an identity as a vendor adapter (or the local dev route) reports it. */
export function cleanIdentity(input) {
  const spec = IDENTITY_PROVIDERS[input?.provider];
  assert(spec, 'invalid_identity', `provider must be one of ${Object.keys(IDENTITY_PROVIDERS).join(', ')}`);
  const instance = input.instance ?? spec.defaultInstance;
  assert(typeof instance === 'string' && spec.instance.test(instance), 'invalid_identity', 'instance does not name a valid vendor instance for this provider');
  assert(typeof input.subject === 'string' && spec.subject.test(input.subject), 'invalid_identity', 'subject must be the vendor\'s immutable user id');
  const display = {};
  for (const [key, pattern] of Object.entries(spec.display)) {
    const value = input.display?.[key];
    if (value !== undefined) { assert(typeof value === 'string' && pattern.test(value), 'invalid_identity', `display.${key} is not valid`); display[key] = value; }
  }
  return { provider: input.provider, instance, subject: input.subject, display, kind: 'user', requirement: spec.requirement };
}

/** The global index key of an identity. */
export const identityIndexKey = i => `${i.provider}|${i.instance}|${i.subject}`;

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

/** The account a vendor identity is linked to, or null (for membership events and assertions). */
export async function identityAccount(env, input) {
  try { return (await rpc(env.REGISTRY, 'global', 'identity-account', { key: identityIndexKey(cleanIdentity(input)) })).account; }
  catch (error) { if (error instanceof ApiError && error.status < 500) return null; throw error; }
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

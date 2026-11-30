/**
 * Membership facts (STATUS B17 VX7, todo/group_gate.md §3): every fact a vendor adapter learns
 * ("identity I is, or is no longer, a member of group G of organisation O") lands in that
 * organisation's roster (RosterDO), which is the one source of truth. From there:
 *
 * - the linked account of that identity, if any, gets its membership record (the per-account
 *   cache organisation requirements read; losing one offboards);
 * - the registry keeps identity → rosters, so an identity linked later is seeded from what the
 *   rosters already know (seedMemberships);
 * - group gates (G3) find their eligible approvers in the roster.
 */
import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { ORG_REQUIREMENTS, validateOrgRequirements } from '../../packages/verify/src/org-requirements.js';
import { MEMBERSHIP_LIMITS } from '../durable-objects/account/memberships.js';
import { cleanIdentity, identityIndexKey, identityAccount } from './identities.js';

/** The RosterDO name of one organisation. */
export const rosterName = (provider, org) => `${provider}|${org}`;

/**
 * Record one fact for a vendor identity: `{ provider (github, entra, google, claude_org,
 * openai_org), org, group?, role?, member, ttl_s?, source }`. Returns { linked, roster: { was, is },
 * revoked }: whether a DBA account holds the identity, its roster membership before and after, and
 * the credentials offboarding revoked.
 */
export async function recordMembership(env, identityInput, input) {
  const record = cleanMembership(input);
  const identity = cleanIdentity(identityInput);
  assert(identity.requirement === record.provider, 'invalid_membership', `A ${identity.provider} identity cannot hold ${record.provider} memberships`);
  // An Entra user's object id belongs to one tenant: its groups are that tenant's.
  assert(record.provider !== 'entra' || identity.instance === record.org, 'invalid_membership', 'An Entra identity is a member only of groups in its own tenant');
  const key = identityIndexKey(identity);
  const roster = rosterName(record.provider, record.org);
  const changed = await rpc(env.ROSTERS, roster, 'roster-set', { group: record.group ?? '', identity: key, member: record.member, role: record.role, ttl_s: record.ttl_s, source: record.source });
  if (changed.first) await rpc(env.REGISTRY, 'global', 'identity-roster-add', { key, roster });
  if (changed.last) await rpc(env.REGISTRY, 'global', 'identity-roster-remove', { key, roster });
  const account = await identityAccount(env, identity);
  if (!account) return { linked: false, roster: { was: changed.was, is: changed.is }, revoked: [] };
  const result = await rpc(env.ACCOUNTS, account, 'membership-set', { identity_key: key, record });
  return { linked: true, roster: { was: changed.was, is: changed.is }, revoked: result.revoked };
}

/** A newly linked identity: copy every live roster fact about it into the account's records. */
export async function seedMemberships(env, account, key) {
  const { rosters } = await rpc(env.REGISTRY, 'global', 'identity-rosters', { key });
  const now = Date.now();
  for (const roster of rosters) {
    const [provider, org] = roster.split('|');
    const { facts } = await rpc(env.ROSTERS, roster, 'roster-identity', { identity: key });
    for (const f of facts) {
      const ttl = Math.max(60, Math.ceil((f.expires_at - now) / 1000));
      await rpc(env.ACCOUNTS, account, 'membership-set', { identity_key: key, record: { provider, org, ...(f.group ? { group: f.group } : {}), ...(f.role ? { role: f.role } : {}), member: true, ttl_s: Math.min(ttl, MEMBERSHIP_LIMITS.maxTtlS), source: f.source } });
    }
  }
}

function cleanMembership(input) {
  const spec = ORG_REQUIREMENTS[input?.provider];
  assert(spec, 'invalid_membership', `provider must be one of ${Object.keys(ORG_REQUIREMENTS).join(', ')}`);
  const value = { [spec.org[0]]: input.org, ...(input.group !== undefined && spec.group ? { [spec.group[0]]: input.group } : {}), ...(input.role !== undefined && spec.role ? { [spec.role[0]]: input.role } : {}) };
  const errors = [];
  validateOrgRequirements({ [input.provider]: value }, 'membership', errors);
  assert(!errors.length && (input.group === undefined || spec.group) && (input.role === undefined || spec.role), 'invalid_membership', errors[0] ?? 'This provider has no groups or roles');
  assert(typeof input.member === 'boolean', 'invalid_membership', 'member must be true or false');
  const ttl = input.ttl_s ?? MEMBERSHIP_LIMITS.defaultTtlS;
  assert(Number.isSafeInteger(ttl) && ttl >= 60 && ttl <= MEMBERSHIP_LIMITS.maxTtlS, 'invalid_membership', `ttl_s must be 60–${MEMBERSHIP_LIMITS.maxTtlS}`);
  assert(typeof input.source === 'string' && /^[a-z0-9_.:-]{1,64}$/.test(input.source), 'invalid_membership', 'source names the adapter that learned it');
  return { provider: input.provider, org: input.org, ...(input.group !== undefined ? { group: input.group } : {}), ...(input.role !== undefined ? { role: input.role } : {}), member: input.member, ttl_s: ttl, source: input.source };
}

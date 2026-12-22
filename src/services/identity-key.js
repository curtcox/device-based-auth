/**
 * Vendor identity validation and registry lookup (task B17 VX7): shared by identities.js,
 * rosters.js, ssf.js and assertion-exchange.js without creating a cycle between identities and
 * rosters.
 */
import { assert, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const EMAIL = /^[^\s@<>"\p{Cc}]{1,64}@[A-Za-z0-9.-]{1,189}$/u;

/**
 * Per provider (the VX1 registry ids): what names the vendor instance, the immutable subject id,
 * and the display members kept to show. `requirement` is the grant `require` member it satisfies.
 */
const IDENTITY_PROVIDERS = Object.freeze({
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

/** The account a vendor identity is linked to, or null (for membership events and assertions). */
export async function identityAccount(env, input) {
  try { return (await rpc(env.REGISTRY, 'global', 'identity-account', { key: identityIndexKey(cleanIdentity(input)) })).account; }
  catch (error) { if (error instanceof ApiError && error.status < 500) return null; throw error; }
}

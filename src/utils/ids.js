const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** A random id like "crd_7Q2M9X4K1BZ0R3P5" (Crockford base32, 80 bits). */
export function randomId(prefix, length = 16) {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  return `${prefix}_${[...bytes].map(b => ALPHABET[b & 31]).join('')}`;
}

/** A deterministic id derived from inputs (used for device ids: one per account and key). */
export async function derivedId(prefix, ...parts) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts.join('\n'))));
  return `${prefix}_${[...digest.slice(0, 16)].map(b => ALPHABET[b & 31]).join('')}`;
}

/** Enrollment tokens begin with this, so secret scanners can recognise one (services/secret-scanning.js). */
export const ENROLLMENT_TOKEN_PREFIX = 'dbae_';

/** Domain name of a site a provenance statement is published for (spec/provenance.md). */
export const PROVENANCE_SITE = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

/** Could this be an account id? (Not whether there is such an account.) */
export const isAccountId = value => typeof value === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(value);

/** A lowercase UUID (Microsoft writes tenant, application and object ids as one). */
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

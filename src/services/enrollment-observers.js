import { assert } from '../utils/errors.js';

const BROKERS = new Set(['cronly.org', 'subetha.us']);

/** Job/webhook brokers may receive revocations without gaining an audience grant. */
export function enrollmentObservers(value, requestedBy, aud) {
  if (value === undefined) return [];
  assert(Array.isArray(value) && value.length <= 1 && value.every(name => BROKERS.has(name) && requestedBy === `https://${name}`), 'invalid_observer', 'A revocation observer must be the requesting first-party job or webhook service');
  assert(new Set([...aud, ...value]).size <= 8, 'invalid_observer', 'Audiences and revocation observers together may name at most eight sites');
  return [...value];
}

/** Pin a broker's request to the DBA account already linked to the job's local account. */
export function requestedAccount(value) {
  if (value === undefined) return null;
  assert(typeof value === 'string' && /^[A-Za-z0-9_:-]{1,128}$/.test(value), 'invalid_account', 'requested_account must be an account identifier');
  return value;
}

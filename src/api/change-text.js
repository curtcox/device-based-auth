import { assert } from '../utils/errors.js';

/** What the change kinds (change-requests.js, list-changes.js) share in checking and describing a change. */

export const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** The first `n` of a list in words, and how many more there are. */
export const some = (list, n) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;

/** Refuse params that are not an object, or that hold anything but `names`. */
export const exactly = (params, names) => assert(params && typeof params === 'object' && !Array.isArray(params) && Object.keys(params).every(k => names.includes(k)), 'invalid_change', `params takes ${names.join(', ')}`);

/** Which live credentials name something, by site and device, or null when none does. */
export function namedBy(credentials) {
  if (!credentials.length) return null;
  const sites = [...new Set(credentials.flatMap(c => c.aud))];
  return `${plural(credentials.length, 'credential')} for ${some(sites, 3)} name${credentials.length === 1 ? 's' : ''} it (${some([...new Set(credentials.map(c => c.device_name ?? c.device_id))], 3)})`;
}

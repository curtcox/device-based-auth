/**
 * Where a connection may register apps (^gateway-register-app). hashbin registers an app for a
 * connection only when the owner named the app's website, so the grant of hashbin:apps:register
 * always carries them as its resources: exact origins ("https://you.github.io"), and
 * "shared:<origin>" for one whose other pages the owner accepted (hashbin
 * src/auth/dba-app-origins.js). The owner names them on the consent screen or with an agent key;
 * the action is never granted without them.
 */
import { assert } from '../utils/errors.js';

export const REGISTER_APPS = 'hashbin:apps:register';
const SHARED = 'shared:';
const MAX_WEBSITES = 20;

/** https, a host and nothing after it, written as its own origin. A `*` would be a pattern in a grant. */
function isExactOrigin(value) {
  if (typeof value !== 'string' || value.length > 200 || value.includes('*')) return false;
  try { const url = new URL(value); return url.protocol === 'https:' && url.origin === value; } catch { return false; }
}

/** The grant's resources for a request's `app_websites` and `app_websites_shared`; [] when it names none. */
export function appWebsites({ app_websites: named, app_websites_shared: shared = false }) {
  if (named === undefined || named === null) return [];
  assert(Array.isArray(named) && named.length <= MAX_WEBSITES && named.every(isExactOrigin), 'invalid_app_websites', `app_websites must list at most ${MAX_WEBSITES} https origins such as https://you.example, with no path or final slash`);
  assert(typeof shared === 'boolean', 'invalid_app_websites', 'app_websites_shared must be true or false');
  const origins = [...new Set(named)];
  return shared ? origins.flatMap(origin => [origin, SHARED + origin]) : origins;
}

/** The actions a consent can give: registering apps only with a website named. */
export function withNamedWebsites(actions, websites) {
  const given = websites.length ? actions : actions.filter(action => action !== REGISTER_APPS);
  assert(given.length, 'app_websites_required', `${REGISTER_APPS} needs app_websites: the websites its apps may use`);
  return given;
}

/** One site's grants for `actions`: registering apps is a grant of its own, for its websites. */
export function siteGrants(actions, { websites = [], limits } = {}) {
  const others = actions.filter(action => action !== REGISTER_APPS);
  assert(others.length === actions.length || websites.length, 'app_websites_required', `${REGISTER_APPS} needs app_websites: the websites its apps may use`);
  const grants = [...(others.length ? [{ actions: others }] : []), ...(others.length < actions.length ? [{ actions: [REGISTER_APPS], resources: websites }] : [])];
  return limits ? [{ ...grants[0], limits }, ...grants.slice(1)] : grants;
}

/** The resources some grants name for registering apps. */
export const websitesIn = grants => grants.find(grant => grant.actions.includes(REGISTER_APPS))?.resources ?? [];

/** The same as the API names them; empty when the grants register no apps. */
export function describeWebsites(grants) {
  const resources = websitesIn(grants);
  if (!resources.length) return {};
  return { app_websites: resources.filter(r => !r.startsWith(SHARED)), app_websites_shared: resources.some(r => r.startsWith(SHARED)) };
}

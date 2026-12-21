/**
 * OAuth refresh answers for the platform adapters whose tokens are a user's own (Google,
 * Microsoft): what their mintUserScopedToken returns, or why the refresh was refused.
 */
import { assert } from '../../utils/errors.js';
import { HOUR_SECONDS } from '../../utils/time.js';

/**
 * @param {{ id: string, name: string, parseScopes: (scope: string) => object }} vendor
 * @param {{ res: Response, data: object }} answer the token endpoint's response and its JSON
 * @param {string[]} asked the scopes asked for, when the answer does not name the ones granted
 */
export function refreshedUserToken({ id, name, parseScopes }, { res, data }, asked) {
  if (!res.ok || !data.access_token) {
    const rejected = data.error === 'invalid_grant' || res.status === 400 || res.status === 401;
    assert(!rejected, `${id}_invalid_grant`, data.error_description || `${name} refresh token rejected; reconnect ${name}`, 401);
    assert(false, `${id}_${res.status}`, data.error_description || `${name} answered HTTP ${res.status}`, 502);
  }
  const expiresAtMs = Date.now() + (Number(data.expires_in) || HOUR_SECONDS) * 1000;
  return {
    access_token: data.access_token,
    expires_at: new Date(expiresAtMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    expires_at_ms: expiresAtMs,
    permissions: parseScopes(data.scope || asked.join(' ')),
    rotated_refresh_token: data.refresh_token || null
  };
}

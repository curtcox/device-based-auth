/**
 * Confidential clients from dynamic registration (STATUS B17 VX6, todo/vendor_integrations.md §4):
 * Microsoft 365 Copilot declarative agents, Copilot Studio and Power Platform connectors register
 * with `token_endpoint_auth_method` `client_secret_post` or `client_secret_basic` and expect a
 * client secret back.
 *
 * Registration stays stateless (src/api/mcp-oauth.js): the signed client_id carries the method
 * and the SHA-256 digest of the secret, so nothing is stored and the secret itself exists only in
 * the registration response. A secret is rotated by registering again, which gives a new client_id
 * (and so a new connector record and consent); the old client keeps working until its owner revokes
 * its connection. PKCE is still required of confidential clients (OAuth 2.1).
 */
import { digest } from './tokens.js';
import { randomId } from '../utils/ids.js';

export const SECRET_METHODS = Object.freeze(['client_secret_post', 'client_secret_basic']);
export const CLIENT_SECRET_PREFIX = 'dbacs';

/** A new secret and the digest the client_id carries. */
export async function newClientSecret() {
  const secret = randomId(CLIENT_SECRET_PREFIX, 32);
  return { secret, hash: await digest(secret) };
}

/**
 * The client authentication a token request presents: HTTP Basic (RFC 6749 §2.3.1, each part
 * form-urlencoded) or `client_secret` in the body. Returns { client_id, secret, basic } or
 * { error } when the header is malformed or disagrees with the body's client_id.
 */
export function presentedClientAuth(request, params) {
  const header = request.headers.get('Authorization') || '';
  if (!/^Basic\s/i.test(header)) return { client_id: params.client_id, secret: typeof params.client_secret === 'string' && params.client_secret ? params.client_secret : null, basic: false };
  let id; let secret;
  try {
    const decoded = atob(header.replace(/^Basic\s+/i, '').trim());
    const colon = decoded.indexOf(':');
    if (colon < 0) return { error: 'Malformed Basic credentials' };
    const part = s => decodeURIComponent(s.replace(/\+/g, ' '));
    id = part(decoded.slice(0, colon)); secret = part(decoded.slice(colon + 1));
  } catch { return { error: 'Malformed Basic credentials' }; }
  if (params.client_id !== undefined && params.client_id !== id) return { error: 'client_id does not match the Basic credentials' };
  if (params.client_secret !== undefined) return { error: 'Use one client authentication method, not two' };
  return { client_id: id, secret, basic: true };
}

/**
 * Does a confidential client's presented secret match? Either method is accepted whichever was
 * registered (Copilot Studio and Power Platform let the admin pick), never both at once.
 */
export async function clientSecretValid(client, presented) {
  if (!presented.secret || presented.secret.length > 256) return false;
  return await digest(presented.secret) === client.secret_hash;
}

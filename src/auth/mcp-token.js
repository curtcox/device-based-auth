import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { REQUEST_LIMITS } from '../utils/limits.js';
import { decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { issuerName, jwks } from '../services/issuer.js';

/** The protected resource: the MCP endpoint's own URL. */
export const mcpResource = env => `${env.APP_ORIGIN}/mcp`;

/** Is this bearer token one of ours for the MCP resource (an at+jwt)? Cheap header check only. */
export function isMcpAccessToken(token) {
  try { return decodeJws(token).header.typ === 'at+jwt'; } catch { return false; }
}

/**
 * Authenticate an MCP access token: signature, issuer, audience, expiry, then the key record
 * (not revoked). It then acts like an API key with the token's scopes. `checkAccount` may refuse
 * the account it opens, before that account is asked.
 */
export async function authenticateMcpToken(token, env, checkAccount) {
  let verified = null;
  try {
    const { header } = decodeJws(token);
    const key = jwks(env).keys.find(k => k.kid === header.kid);
    if (key) verified = await verifyJws(token, key);
  } catch { verified = null; }
  const p = verified?.payload;
  assert(p && p.iss === issuerName(env) && p.aud === mcpResource(env) && Number.isSafeInteger(p.exp) && p.exp > Math.floor(Date.now() / 1000) && typeof p.sub === 'string' && typeof p.key_id === 'string', 'invalid_token', 'Access token is invalid or expired', 401);
  checkAccount(p.sub);
  const key = await rpc(env.ACCOUNTS, p.sub, 'authenticate-oauth-key', { id: p.key_id, rate: { id: p.key_id, limit: REQUEST_LIMITS.other } });
  const { scopes: approved, ...limits } = key;
  const scopes = String(p.scope || '').split(' ').filter(s => approved.includes(s));
  return { account: p.sub, key_id: p.key_id, scopes, ...limits, session: false, kind: 'key', oauth: true, rated: true };
}

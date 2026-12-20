import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { parseScopes } from '../auth/scopes.js';
import { signToken, digest } from '../auth/tokens.js';
import { API_KEY_PREFIX } from '../auth/middleware.js';
import { requireRecentSignIn } from '../auth/reverify.js';

const keyName = name => String(name ?? 'API key').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 64) || 'API key';

/** Check a new key's name and scopes. */
export function cleanKeyInput(body) {
  const scopes = parseScopes(body?.scopes);
  assert(scopes, 'invalid_scopes', 'scopes must list known scopes (an API key cannot hold keys:write)');
  return { name: keyName(body.name), scopes };
}

/** Make a key; its secret is in the answer and nowhere else. The same `id` again answers the same key. */
export async function makeKey(env, account, { name, scopes }, id = randomId('key', 12)) {
  const secret = await signToken(API_KEY_PREFIX, { account, id }, env.TOKEN_SIGNING_KEY);
  const key = await rpc(env.ACCOUNTS, account, 'create-key', { id, name, scopes, hash: await digest(secret) });
  return { ...key, secret };
}

/**
 * Account API keys. The owner makes one in the dashboard; a device holding dba:keys:write lists and
 * revokes them, and asks for a new one with a change request (change-requests.js, key_create). The
 * secret is shown once; only its digest is stored.
 */
export async function keys(route, request, env, auth) {
  if (request.method === 'GET') return rpc(env.ACCOUNTS, auth.account, 'list-keys');
  if (request.method === 'DELETE') return rpc(env.ACCOUNTS, auth.account, 'revoke-key', { id: route.params.id });
  requireRecentSignIn(auth, 'create an API key', 'key_create');
  return makeKey(env, auth.account, cleanKeyInput(await readJson(request)));
}

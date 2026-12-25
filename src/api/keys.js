import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { randomId } from '../utils/ids.js';
import { parseScopes, SITE_KEY_SCOPES } from '../auth/scopes.js';
import { signToken, digest } from '../auth/tokens.js';
import { API_KEY_PREFIX } from '../auth/middleware.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { mayActFor } from '../services/site-delegate.js';

const keyName = name => String(name ?? 'API key').replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 64) || 'API key';

const MAX_SITES = 8;

/** The only sites a new key may act for: registered, and this account's. Nothing is read as "none", which would mean all. */
async function keyAudiences(env, account, value) {
  assert(Array.isArray(value) && value.length >= 1 && value.length <= MAX_SITES && value.every(name => typeof name === 'string'), 'invalid_audience', `audiences must list 1–${MAX_SITES} of your sites by hostname; leave it out for a key that works for all of them`);
  const names = [...new Set(value.map(name => name.toLowerCase()))];
  const known = await rpc(env.REGISTRY, 'global', 'get-many', { names });
  for (const name of names) assert(mayActFor(known[name], account), 'forbidden', `You do not own ${name}: a key can be limited only to your own sites, and one you may act for`, 403);
  return names;
}

/** Check a new key's name, scopes and the sites it is limited to (`audiences`, absent for none). */
export async function cleanKeyInput(env, account, body) {
  const scopes = parseScopes(body?.scopes);
  assert(scopes, 'invalid_scopes', 'scopes must list known scopes (an API key cannot hold keys:write)');
  const name = keyName(body.name);
  if (body.audiences === undefined) return { name, scopes };
  const wide = scopes.filter(scope => !SITE_KEY_SCOPES.includes(scope));
  assert(!wide.length, 'invalid_scopes', `A key limited to sites can hold only ${SITE_KEY_SCOPES.join(' and ')}: ${wide.join(', ')} would reach the whole account`);
  return { name, scopes, audiences: await keyAudiences(env, account, body.audiences) };
}

/** Make a key; its secret is in the answer and nowhere else. The same `id` again answers the same key. */
export async function makeKey(env, account, { name, scopes, audiences }, id = randomId('key', 12)) {
  const secret = await signToken(API_KEY_PREFIX, { account, id }, env.TOKEN_SIGNING_KEY);
  const key = await rpc(env.ACCOUNTS, account, 'create-key', { id, name, scopes, audiences, hash: await digest(secret) });
  // Never hand out a key that would reach further than was asked.
  assert(JSON.stringify(key.audiences) === JSON.stringify(audiences), 'key_not_limited', 'The key was not made as asked; revoke it and try again', 500);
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
  return makeKey(env, auth.account, await cleanKeyInput(env, auth.account, await readJson(request)));
}

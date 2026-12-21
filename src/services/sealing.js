/**
 * Sealing for the customer secrets gates need (TOTP seeds now; Duo and Okta keys later), STATUS
 * B7 / done/additional_gates.md §7. AES-256-GCM under a Worker secret, GATE_SEALING_KEYS: a JSON
 * list of { kid, key } (key: 32 random bytes, base64), the first one sealing and every one
 * unsealing, so a key can be rotated by putting a new one first and re-sealing at leisure.
 * Each blob has its own random nonce and is bound (AAD) to the account and gate it belongs to, so
 * a blob copied to another gate or account does not open. Sealed blobs live only in the account's
 * Durable Object and are never returned, logged or put in audit details.
 */
import { b64u, unb64u } from '../../packages/verify/src/jose.js';

const encoder = new TextEncoder();

/** The keys in a sealing secret: a JSON list of { kid, key }. `names` says where it comes from. */
async function importKeys(source, names) {
  let list;
  try { list = JSON.parse(source || '[]'); } catch { list = []; }
  if (!Array.isArray(list) || !list.length) throw new Error(`${names} is missing or invalid`);
  return Promise.all(list.map(async ({ kid, key }) => {
    const raw = Uint8Array.from(atob(String(key)), c => c.charCodeAt(0));
    if (typeof kid !== 'string' || raw.length !== 32) throw new Error('Sealing key entries need a kid and a 32-byte base64 key');
    return { kid, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) };
  }));
}

/**
 * Seal and open bytes under the first of the Worker secrets `names` that is set, bound to `aad`.
 * Imported keys are kept until the secret changes. `what` names the key in errors.
 */
function sealer(what, names, aad) {
  let cache = { source: null, keys: [] };
  const missing = names.length > 1 ? `${names[0]} (or ${names.slice(1).join('/')})` : names[0];
  const keys = async env => {
    const source = names.map(name => env[name]).find(Boolean);
    if (!cache.keys.length || cache.source !== source) cache = { source, keys: await importKeys(source, missing) };
    return cache.keys;
  };
  return {
    async seal(env, scope, bytes) {
      const [active] = await keys(env);
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(aad(scope)) }, active.key, bytes));
      return { kid: active.kid, iv: b64u(iv), ct: b64u(ct) };
    },
    async unseal(env, scope, blob) {
      const key = (await keys(env)).find(k => k.kid === blob?.kid);
      if (!key) throw new Error(`${what} sealing key ${blob?.kid} is not configured`);
      return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(blob.iv), additionalData: encoder.encode(aad(scope)) }, key.key, unb64u(blob.ct)));
    }
  };
}

const gates = sealer('gate', ['GATE_SEALING_KEYS'], ({ account, gateId }) => `dba-gate-secret\n${account}\n${gateId}`);
const provider = sealer('provider', ['PROVIDER_SEALING_KEYS', 'GATE_SEALING_KEYS'],
  ({ provider: name, instance, installationId, kind }) => `dba-provider-secret\n${name}\n${instance}\n${installationId}\n${kind}`);
const providerDpop = sealer('provider DPoP', ['PROVIDER_DPOP_SEALING_KEYS', 'PROVIDER_SEALING_KEYS', 'GATE_SEALING_KEYS'],
  ({ provider: name, instance, installationId, account }) => `dba-provider-dpop\n${name}\n${instance}\n${installationId}\n${account}`);

const toJson = value => encoder.encode(JSON.stringify(value));
const fromJson = bytes => JSON.parse(new TextDecoder().decode(bytes));

/** Seal bytes for one gate of one account: { kid, iv, ct } (base64url). */
export const seal = (env, scope, bytes) => gates.seal(env, scope, bytes);

/** Open a sealed blob; throws when the key is unknown or the blob belongs elsewhere. */
export const unseal = (env, scope, blob) => gates.unseal(env, scope, blob);

/**
 * Seal a JSON-serializable vendor secret (refresh token, handed-out token) for VX3 ProviderDO.
 * Uses PROVIDER_SEALING_KEYS when set, else GATE_SEALING_KEYS, bound by AAD to provider+instance+installation+kind.
 */
export const sealProviderSecret = (env, scope, value) => provider.seal(env, scope, toJson(value));

/** Open a sealed VX3 provider secret; throws when the key is unknown or AAD does not match. */
export const unsealProviderSecret = async (env, scope, blob) => fromJson(await provider.unseal(env, scope, blob));

/**
 * Seal a per-account provider DPoP private key apart from the refresh token (B17 VX3, B16 GO1 §6.3).
 * Uses PROVIDER_DPOP_SEALING_KEYS when set so leaking the token sealing key alone cannot open it.
 */
export const sealProviderDpopKey = (env, scope, jwk) => providerDpop.seal(env, scope, toJson(jwk));

/** Open a sealed per-account provider DPoP private key. */
export const unsealProviderDpopKey = async (env, scope, blob) => fromJson(await providerDpop.unseal(env, scope, blob));

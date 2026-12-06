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
let cache = { source: null, keys: [] };

async function keys(env) {
  if (cache.source !== env.GATE_SEALING_KEYS) {
    let list;
    try { list = JSON.parse(env.GATE_SEALING_KEYS || '[]'); } catch { list = []; }
    if (!Array.isArray(list) || !list.length) throw new Error('GATE_SEALING_KEYS is missing or invalid');
    const imported = [];
    for (const { kid, key } of list) {
      const raw = Uint8Array.from(atob(String(key)), c => c.charCodeAt(0));
      if (typeof kid !== 'string' || raw.length !== 32) throw new Error('GATE_SEALING_KEYS entries need a kid and a 32-byte base64 key');
      imported.push({ kid, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) });
    }
    cache = { source: env.GATE_SEALING_KEYS, keys: imported };
  }
  return cache.keys;
}

const aad = (account, gateId) => encoder.encode(`dba-gate-secret\n${account}\n${gateId}`);

/** Seal bytes for one gate of one account: { kid, iv, ct } (base64url). */
export async function seal(env, { account, gateId }, bytes) {
  const [active] = await keys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(account, gateId) }, active.key, bytes));
  return { kid: active.kid, iv: b64u(iv), ct: b64u(ct) };
}

/** Open a sealed blob; throws when the key is unknown or the blob belongs elsewhere. */
export async function unseal(env, { account, gateId }, blob) {
  const key = (await keys(env)).find(k => k.kid === blob?.kid);
  if (!key) throw new Error(`gate sealing key ${blob?.kid} is not configured`);
  return new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(blob.iv), additionalData: aad(account, gateId) }, key.key, unb64u(blob.ct)));
}

let providerCache = { source: null, keys: [] };

async function providerKeys(env) {
  const rawSource = env.PROVIDER_SEALING_KEYS || env.GATE_SEALING_KEYS;
  if (providerCache.source !== rawSource) {
    let list;
    try { list = JSON.parse(rawSource || '[]'); } catch { list = []; }
    if (!Array.isArray(list) || !list.length) throw new Error('PROVIDER_SEALING_KEYS (or GATE_SEALING_KEYS) is missing or invalid');
    const imported = [];
    for (const { kid, key } of list) {
      const raw = Uint8Array.from(atob(String(key)), c => c.charCodeAt(0));
      if (typeof kid !== 'string' || raw.length !== 32) throw new Error('Sealing key entries need a kid and a 32-byte base64 key');
      imported.push({ kid, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) });
    }
    providerCache = { source: rawSource, keys: imported };
  }
  return providerCache.keys;
}

const providerAad = ({ provider, instance, installationId, kind }) =>
  encoder.encode(`dba-provider-secret\n${provider}\n${instance}\n${installationId}\n${kind}`);

/**
 * Seal a JSON-serializable vendor secret (refresh token, handed-out token) for VX3 ProviderDO.
 * Uses PROVIDER_SEALING_KEYS when set, else GATE_SEALING_KEYS, bound by AAD to provider+instance+installation+kind.
 */
export async function sealProviderSecret(env, scope, value) {
  const [active] = await providerKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = encoder.encode(JSON.stringify(value));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: providerAad(scope) }, active.key, bytes));
  return { kid: active.kid, iv: b64u(iv), ct: b64u(ct) };
}

/** Open a sealed VX3 provider secret; throws when the key is unknown or AAD does not match. */
export async function unsealProviderSecret(env, scope, blob) {
  const key = (await providerKeys(env)).find(k => k.kid === blob?.kid);
  if (!key) throw new Error(`provider sealing key ${blob?.kid} is not configured`);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(blob.iv), additionalData: providerAad(scope) }, key.key, unb64u(blob.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

let providerDpopCache = { source: null, keys: [] };

async function providerDpopKeys(env) {
  const rawSource = env.PROVIDER_DPOP_SEALING_KEYS || env.PROVIDER_SEALING_KEYS || env.GATE_SEALING_KEYS;
  if (providerDpopCache.source !== rawSource) {
    let list;
    try { list = JSON.parse(rawSource || '[]'); } catch { list = []; }
    if (!Array.isArray(list) || !list.length) throw new Error('PROVIDER_DPOP_SEALING_KEYS (or PROVIDER_SEALING_KEYS/GATE_SEALING_KEYS) is missing or invalid');
    const imported = [];
    for (const { kid, key } of list) {
      const raw = Uint8Array.from(atob(String(key)), c => c.charCodeAt(0));
      if (typeof kid !== 'string' || raw.length !== 32) throw new Error('Sealing key entries need a kid and a 32-byte base64 key');
      imported.push({ kid, key: await crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']) });
    }
    providerDpopCache = { source: rawSource, keys: imported };
  }
  return providerDpopCache.keys;
}

const providerDpopAad = ({ provider, instance, installationId, account }) =>
  encoder.encode(`dba-provider-dpop\n${provider}\n${instance}\n${installationId}\n${account}`);

/**
 * Seal a per-account provider DPoP private key apart from the refresh token (B17 VX3, B16 GO1 §6.3).
 * Uses PROVIDER_DPOP_SEALING_KEYS when set so leaking the token sealing key alone cannot open it.
 */
export async function sealProviderDpopKey(env, scope, jwk) {
  const [active] = await providerDpopKeys(env);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: providerDpopAad(scope) }, active.key, encoder.encode(JSON.stringify(jwk))));
  return { kid: active.kid, iv: b64u(iv), ct: b64u(ct) };
}

/** Open a sealed per-account provider DPoP private key. */
export async function unsealProviderDpopKey(env, scope, blob) {
  const key = (await providerDpopKeys(env)).find(k => k.kid === blob?.kid);
  if (!key) throw new Error(`provider DPoP sealing key ${blob?.kid} is not configured`);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64u(blob.iv), additionalData: providerDpopAad(scope) }, key.key, unb64u(blob.ct));
  return JSON.parse(new TextDecoder().decode(plain));
}

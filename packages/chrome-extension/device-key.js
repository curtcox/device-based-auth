// Generated from packages/device-key/device-key.js by scripts/sync-device-key.mjs. Do not edit.
/**
 * A browser device key for the clients that cannot load the browser SDK: the Chrome extension,
 * the Office add-in and the SPFx web parts. Each ships a copy of this file beside its core.js
 * (scripts/sync-device-key.mjs writes them, and a test fails on drift), because an extension
 * loads only files inside its own folder.
 *
 * The P-256 key is made with `extractable: false`, so its private half never leaves the
 * client's origin: enrollments and DPoP proofs are signed in place.
 */

const enc = new TextEncoder();

/** Base64url encode a Uint8Array or string. */
export function b64u(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** Generate a non-extractable ES256 (P-256) device keypair for this origin. */
export async function generateDeviceKeyPair() {
  return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
}

/** Export the public half of a P-256 keypair as a canonical JWK (never contains `d`). */
export async function exportPublicJwk(publicKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', publicKey);
  return { kty, crv, x, y };
}

/** Sign a compact ES256 JWS with the non-extractable private key. */
export async function signEs256Jws(header, payload, privateKey) {
  const signingInput = `${b64u(JSON.stringify({ alg: 'ES256', ...header }))}.${b64u(JSON.stringify(payload))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(signingInput)));
  return `${signingInput}.${b64u(sig)}`;
}

/** Build a `dba-enroll+jwt`, valid for ten minutes, asking devicebasedauth.org for `grants` at `aud`. */
export async function buildEnrollJwt({ keyPair, name, aud, grants, now = Date.now() }) {
  const jwk = await exportPublicJwk(keyPair.publicKey);
  const iat = Math.floor(now / 1000);
  return signEs256Jws(
    { typ: 'dba-enroll+jwt', jwk },
    { iat, exp: iat + 600, name, aud: [...aud], grants, key_protection: 'webcrypto-non-extractable' },
    keyPair.privateKey
  );
}

/** Build an RFC 9449 DPoP proof (`typ: dpop+jwt`) for one HTTP request. */
export async function buildDpopProof({ keyPair, method, url, credential, nonce, now = Date.now() }) {
  const jwk = await exportPublicJwk(keyPair.publicKey);
  const u = new URL(url);
  const payload = {
    jti: b64u(crypto.getRandomValues(new Uint8Array(16))),
    htm: method.toUpperCase(),
    htu: `${u.origin}${u.pathname}`,
    iat: Math.floor(now / 1000)
  };
  if (credential) payload.ath = b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(credential))));
  if (nonce) payload.nonce = nonce;
  return signEs256Jws({ typ: 'dpop+jwt', jwk }, payload, keyPair.privateKey);
}

/**
 * A DPoP-authenticated fetch, sent again once with the server's nonce on a 401 that carries one.
 * devicebasedauth.org and its sibling sites take the credential as `DBA <credential>`.
 * `accept` adds an Accept header; `now` gives the proof's time.
 */
export async function dpopFetch(url, { method = 'GET', body, contentType, accept, keyPair, credential, fetcher = fetch, now = () => Date.now() }) {
  const send = async nonce => {
    const proof = await buildDpopProof({ keyPair, method, url, credential, nonce, now: now() });
    const headers = { Authorization: `DBA ${credential}`, DPoP: proof };
    if (accept) headers.Accept = accept;
    if (contentType) headers['Content-Type'] = contentType;
    return fetcher(url, { method, headers, ...(body !== undefined ? { body } : {}) });
  };
  let res = await send();
  if (res.status === 401) {
    const nonce = res.headers?.get?.('DPoP-Nonce');
    if (nonce) res = await send(nonce);
  }
  return res;
}

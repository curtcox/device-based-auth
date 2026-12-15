/**
 * Pure WebCrypto + DBA/sibling API helpers for the Chrome extension (task B16 GO11 §15.3).
 *
 * The extension's P-256 device keypair is generated with `extractable: false` and stored in
 * IndexedDB in the extension's own origin. The private key never leaves the extension; approvals
 * always open https://devicebasedauth.org in a regular browser tab.
 */

export const DEFAULT_ORIGINS = Object.freeze({
  dba: 'https://devicebasedauth.org',
  hashbin: 'https://hashbin.org',
  cronly: 'https://cronly.org',
  subetha: 'https://subetha.us'
});

export const EXTENSION_AUDIENCES = Object.freeze(['hashbin.org', 'cronly.org', 'subetha.us']);

export const DEFAULT_GRANTS = Object.freeze([
  { actions: ['hashbin:content:write'], resources: ['*'] },
  { actions: ['cronly:change'], resources: ['*'] },
  { actions: ['subetha:subscribe'], resources: ['*'] }
]);

const enc = new TextEncoder();

/** Base64url encode a Uint8Array or string. */
export function b64u(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** Generate a non-extractable ES256 (P-256) device keypair for the extension origin. */
export async function generateDeviceKeyPair() {
  return crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign', 'verify']
  );
}

/** Export the public half of a P-256 keypair as a canonical JWK (never contains `d`). */
export async function exportPublicJwk(publicKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', publicKey);
  return { kty, crv, x, y };
}

/** Sign a compact ES256 JWS with the non-extractable private key. */
export async function signEs256Jws(header, payload, privateKey) {
  const signingInput = `${b64u(JSON.stringify({ alg: 'ES256', ...header }))}.${b64u(JSON.stringify(payload))}`;
  const sig = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(signingInput))
  );
  return `${signingInput}.${b64u(sig)}`;
}

/** Build a `dba-enroll+jwt` signed by the extension's non-extractable device key. */
export async function buildEnrollRequest({ keyPair, name = 'Chrome extension', aud = EXTENSION_AUDIENCES, grants = DEFAULT_GRANTS, now = Date.now() }) {
  const publicJwk = await exportPublicJwk(keyPair.publicKey);
  const iat = Math.floor(now / 1000);
  return signEs256Jws(
    { typ: 'dba-enroll+jwt', jwk: publicJwk },
    { iat, exp: iat + 600, name, aud: [...aud], grants, key_protection: 'webcrypto-non-extractable' },
    keyPair.privateKey
  );
}

/** Build an RFC 9449 DPoP proof (`typ: dpop+jwt`) for one HTTP request. */
export async function buildDpopProof({ keyPair, method, url, credential, nonce, now = Date.now() }) {
  const publicJwk = await exportPublicJwk(keyPair.publicKey);
  const u = new URL(url);
  const htu = `${u.origin}${u.pathname}`;
  const jti = b64u(crypto.getRandomValues(new Uint8Array(16)));
  const payload = { jti, htm: method.toUpperCase(), htu, iat: Math.floor(now / 1000) };
  if (credential) {
    const hash = await crypto.subtle.digest('SHA-256', enc.encode(credential));
    payload.ath = b64u(new Uint8Array(hash));
  }
  if (nonce) payload.nonce = nonce;
  return signEs256Jws({ typ: 'dpop+jwt', jwk: publicJwk }, payload, keyPair.privateKey);
}

/** Validate a page URL before publishing or watching it (http/https only). */
export function cleanPageUrl(raw) {
  if (typeof raw !== 'string') throw new Error('Only http:// and https:// pages can be shared');
  let u;
  try { u = new URL(raw); } catch { throw new Error('Invalid page URL'); }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') {
    throw new Error('Only http:// and https:// pages can be shared');
  }
  return u.toString();
}

/** Perform an authenticated DBA + DPoP fetch (retrying once on 401 use_dpop_nonce). */
export async function dbaFetch({ keyPair, credential, url, method = 'GET', body, contentType, fetcher = fetch }) {
  const send = async nonce => {
    const proof = await buildDpopProof({ keyPair, method, url, credential, nonce });
    const headers = { Authorization: `DBA ${credential}`, DPoP: proof };
    if (contentType) headers['Content-Type'] = contentType;
    return fetcher(url, { method, headers, ...(body !== undefined ? { body } : {}) });
  };
  let res = await send();
  if (res.status === 401) {
    const nonce = res.headers?.get('DPoP-Nonce');
    if (nonce) res = await send(nonce);
  }
  return res;
}

/** Start enrollment on devicebasedauth.org and return `{ id, approve_url, complete_token }`. */
export async function startEnrollment({ keyPair, origins = DEFAULT_ORIGINS, name = 'Chrome extension', fetcher = fetch }) {
  const request = await buildEnrollRequest({ keyPair, name });
  const res = await fetcher(`${origins.dba}/api/v1/enroll/start`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ request })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Enrollment start failed (${res.status})`);
  return data;
}

/** Complete a pending enrollment once approved on devicebasedauth.org. */
export async function completeEnrollment({ id, origins = DEFAULT_ORIGINS, fetcher = fetch }) {
  const res = await fetcher(`${origins.dba}/api/v1/enroll/complete`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id })
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || `Enrollment complete failed (${res.status})`);
  return data;
}

/** Publish a page link or selected text snippet to hashbin.org. */
export async function publishToHashbin({ keyPair, credential, pageUrl, title = '', selection = '', origins = DEFAULT_ORIGINS, fetcher = fetch }) {
  const url = cleanPageUrl(pageUrl);
  const content = selection && selection.trim()
    ? `${title ? `# ${title.trim()}\n\n` : ''}${selection.trim()}\n\nSource: ${url}\n`
    : `${title ? `# ${title.trim()}\n\n` : ''}${url}\n`;
  const res = await dbaFetch({
    keyPair, credential, method: 'POST', url: `${origins.hashbin}/api/content`,
    contentType: 'text/markdown; charset=utf-8', body: content, fetcher
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `hashbin answered ${res.status}`);
  return data;
}

/** Create a cronly.org watch job for a page URL. */
export async function watchWithCronly({ keyPair, credential, pageUrl, title = '', schedule = '0 */6 * * *', origins = DEFAULT_ORIGINS, fetcher = fetch }) {
  const url = cleanPageUrl(pageUrl);
  const name = `Watch: ${(title || new URL(url).hostname).slice(0, 60)}`;
  const res = await dbaFetch({
    keyPair, credential, method: 'POST', url: `${origins.cronly}/api/jobs`,
    contentType: 'application/json',
    body: JSON.stringify({ name, schedule, action: { type: 'http', method: 'GET', url } }),
    fetcher
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `cronly answered ${res.status}`);
  return data;
}

/** A subetha.us topic name: `@handle/name` (or `@me/name`) or a secret `t_…` topic. */
export const SUBETHA_TOPIC = /^(@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}|t_[a-z2-7]{26})$/;

/**
 * Newline-delimited subetha envelopes → `{ id, title, body }` messages (keepalives and other
 * events skipped; an end-to-end encrypted message keeps no body here).
 */
export function subethaMessages(ndjson) {
  const out = [];
  for (const line of String(ndjson).split('\n')) {
    if (!line.trim()) continue;
    let m;
    try { m = JSON.parse(line); } catch { continue; }
    if (!m || typeof m !== 'object' || (m.event ?? 'message') !== 'message' || typeof m.id !== 'string') continue;
    out.push({ id: m.id, title: typeof m.title === 'string' ? m.title : '', body: m.enc ? '' : typeof m.message === 'string' ? m.message : '' });
  }
  return out;
}

/** Poll a subetha.us topic (GET /{topic}/json?poll=1) for messages after `sinceId`. */
export async function pollSubethaTopic({ keyPair, credential, topic, sinceId = null, origins = DEFAULT_ORIGINS, fetcher = fetch }) {
  if (!topic || !SUBETHA_TOPIC.test(topic)) throw new Error('Invalid subetha topic name (expected @handle/name)');
  const res = await dbaFetch({
    keyPair, credential, method: 'GET',
    url: `${origins.subetha}/${topic}/json?poll=1&since=${sinceId ? encodeURIComponent(sinceId) : '10m'}`,
    fetcher
  });
  const text = await res.text().catch(() => '');
  if (!res.ok) {
    let error = '';
    try { error = JSON.parse(text).error || ''; } catch { /* not JSON */ }
    throw new Error(error || `subetha answered ${res.status}`);
  }
  return subethaMessages(text);
}

/**
 * Pure WebCrypto + DBA/sibling API helpers for the Chrome extension (task B16 GO11 §15.3).
 *
 * The extension's P-256 device keypair is generated with `extractable: false` and stored in
 * IndexedDB in the extension's own origin. The private key never leaves the extension; approvals
 * always open https://devicebasedauth.org in a regular browser tab.
 */

import { buildEnrollJwt, dpopFetch } from './device-key.js';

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

export { b64u, generateDeviceKeyPair, exportPublicJwk, signEs256Jws, buildDpopProof } from './device-key.js';

/** Build a `dba-enroll+jwt` signed by the extension's non-extractable device key. */
export async function buildEnrollRequest({ keyPair, name = 'Chrome extension', aud = EXTENSION_AUDIENCES, grants = DEFAULT_GRANTS, now = Date.now() }) {
  return buildEnrollJwt({ keyPair, name, aud, grants, now });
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
  return dpopFetch(url, { method, body, contentType, keyPair, credential, fetcher });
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

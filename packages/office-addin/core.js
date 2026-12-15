/**
 * Core logic for the Microsoft 365 Office Add-in (task B15 MS9 §14).
 *
 * Hosted at `https://office.devicebasedauth.org`. Device private keys stay non-extractable inside
 * the add-in's own origin; enrollments, approvals and gates open `https://devicebasedauth.org`
 * via the Office Dialog API and never run inside the taskpane.
 */

export const OFFICE_ORIGINS = Object.freeze({
  addin: 'https://office.devicebasedauth.org',
  dba: 'https://devicebasedauth.org',
  hashbin: 'https://hashbin.org',
  cronly: 'https://cronly.org',
  subetha: 'https://subetha.us'
});

export const OFFICE_AUDIENCES = Object.freeze([
  'devicebasedauth.org',
  'hashbin.org',
  'cronly.org',
  'subetha.us'
]);

export const OFFICE_DEFAULT_GRANTS = Object.freeze([
  { actions: ['dba:account:read', 'dba:provenance:sign'], resources: ['*'] },
  { actions: ['hashbin:content:write'], resources: ['*'] },
  { actions: ['cronly:change', 'cronly:read'], resources: ['*'] },
  { actions: ['subetha:publish'], resources: ['*'] }
]);

const enc = new TextEncoder();
const SAFE_ID = /^[A-Za-z0-9._:@/-]{1,128}$/;
/** A subetha.us topic name: `@handle/name` (or `@me/name`) or a secret `t_…` topic. */
export const SUBETHA_TOPIC = /^(@[a-z0-9](?:[a-z0-9-]{0,37}[a-z0-9])?\/[A-Za-z0-9_-]{1,64}|t_[a-z2-7]{26})$/;

function b64u(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

/** Generate a non-extractable ES256 device keypair for the Office add-in origin. */
export async function generateAddinKeyPair() {
  return crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
}

/** Export only the public half of a P-256 keypair as a canonical JWK. */
export async function exportPublicJwk(publicKey) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', publicKey);
  return { kty, crv, x, y };
}

async function signEs256(header, payload, privateKey) {
  const signingInput = `${b64u(JSON.stringify({ alg: 'ES256', ...header }))}.${b64u(JSON.stringify(payload))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, privateKey, enc.encode(signingInput)));
  return `${signingInput}.${b64u(sig)}`;
}

/** Build a `dba-enroll+jwt` for opening the Office Dialog API approval flow on devicebasedauth.org. */
export async function buildAddinEnrollRequest({ keyPair, name = 'Microsoft 365 Office add-in', aud = OFFICE_AUDIENCES, grants = OFFICE_DEFAULT_GRANTS, now = Date.now() }) {
  const jwk = await exportPublicJwk(keyPair.publicKey);
  const iat = Math.floor(now / 1000);
  return signEs256(
    { typ: 'dba-enroll+jwt', jwk },
    { iat, exp: iat + 600, name, aud: [...aud], grants, key_protection: 'webcrypto-non-extractable' },
    keyPair.privateKey
  );
}

/** Build an RFC 9449 DPoP proof for a DBA/sibling API call. */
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
  return signEs256({ typ: 'dpop+jwt', jwk }, payload, keyPair.privateKey);
}

/** Perform a DPoP-authenticated fetch with automatic 401 DPoP-Nonce retry. */
export async function dpopFetch(url, { method = 'GET', body, contentType, keyPair, credential, fetcher = fetch, now = () => Date.now() }) {
  const run = async nonce => {
    const proof = await buildDpopProof({ keyPair, method, url, credential, nonce, now: now() });
    // devicebasedauth.org and its sibling sites take the credential as `DBA <credential>`.
    const headers = { Authorization: `DBA ${credential}`, DPoP: proof, Accept: 'application/json' };
    if (contentType) headers['Content-Type'] = contentType;
    return fetcher(url, { method, headers, ...(body !== undefined ? { body } : {}) });
  };
  let res = await run();
  if (res.status === 401) {
    const nonce = res.headers?.get?.('DPoP-Nonce');
    if (nonce) res = await run(nonce);
  }
  return res;
}

/** Serialize a 2D Excel range (`values[][]`) into RFC 4180 CSV text. */
export function serializeExcelRangeCsv(values) {
  if (!Array.isArray(values) || values.length === 0) throw new Error('Excel range must be a non-empty 2D array');
  return values.map(row => {
    if (!Array.isArray(row)) throw new Error('Each Excel row must be an array');
    return row.map(cell => {
      const s = cell === null || cell === undefined ? '' : String(cell);
      return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    }).join(',');
  }).join('\r\n');
}

/**
 * Word / PowerPoint / Excel: publish document or CSV content to hashbin.org and sign a
 * DBA provenance statement (`microsoft.word`, `microsoft.powerpoint`, or `microsoft.excel`).
 */
export async function publishOfficeContent({
  host, title, content, contentType = 'text/plain; charset=utf-8', alias, itemRef = {},
  keyPair, credential, origins = OFFICE_ORIGINS, fetcher = fetch, now = () => Date.now()
}) {
  const kindMap = { word: 'microsoft.word', powerpoint: 'microsoft.powerpoint', excel: 'microsoft.excel' };
  const sourceKind = kindMap[String(host || '').toLowerCase()];
  if (!sourceKind) throw new Error('host must be word, powerpoint, or excel');
  const bytes = typeof content === 'string' ? enc.encode(content) : new Uint8Array(content);
  if (!bytes.byteLength) throw new Error('content must not be empty');
  const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes));

  const pubRes = await dpopFetch(`${origins.hashbin}/api/content`, {
    method: 'POST', body: bytes, contentType, keyPair, credential, fetcher, now
  });
  const pubData = await pubRes.json().catch(() => ({}));
  if (!pubRes.ok) throw new Error(pubData.error || `hashbin answered HTTP ${pubRes.status}`);

  const provBody = JSON.stringify({
    content_hash: sha256,
    source: { kind: sourceKind, title: String(title || '').slice(0, 256), ...itemRef },
    ...(alias ? { alias } : {})
  });
  const provRes = await dpopFetch(`${origins.dba}/api/v1/provenance`, {
    method: 'POST', body: provBody, contentType: 'application/json', keyPair, credential, fetcher, now
  });
  const provData = await provRes.json().catch(() => ({}));
  if (!provRes.ok) throw new Error(provData.error || `provenance answered HTTP ${provRes.status}`);

  return { published: pubData, provenance: provData, sha256, sourceKind };
}

/** Excel "Publish this range": serialize selected values to CSV and publish with `microsoft.excel` provenance. */
export async function publishExcelRange({ sheetName, address, values, alias, keyPair, credential, origins = OFFICE_ORIGINS, fetcher = fetch, now = () => Date.now() }) {
  const csv = serializeExcelRangeCsv(values);
  return publishOfficeContent({
    host: 'excel',
    title: `${sheetName || 'Sheet'}!${address || 'A1'}`,
    content: csv,
    contentType: 'text/csv; charset=utf-8',
    alias,
    itemRef: { sheet: String(sheetName || '').slice(0, 128), range: String(address || '').slice(0, 64) },
    keyPair, credential, origins, fetcher, now
  });
}

/**
 * Outlook "Notify through subetha": sends only the message item id and subject by default;
 * message body is NEVER sent unless the user explicitly passes `includeBody: true`.
 */
export async function notifyOutlookMessage({
  itemId, subject = '', includeBody = false, bodyText = '', topic,
  keyPair, credential, origins = OFFICE_ORIGINS, fetcher = fetch, now = () => Date.now()
}) {
  if (!itemId || typeof itemId !== 'string') throw new Error('Outlook itemId is required');
  if (!topic || typeof topic !== 'string' || !SUBETHA_TOPIC.test(topic)) throw new Error('Valid SubEtha topic is required (@handle/name)');
  // A whole envelope to POST / (subetha's JSON publish); the Outlook item rides as an extension field.
  const envelope = {
    topic,
    title: String(subject || 'Outlook message').slice(0, 256),
    message: includeBody === true ? String(bodyText).slice(0, 8192) : `Outlook message: ${String(subject || itemId).slice(0, 256)}`,
    tags: ['outlook'],
    outlook: { item_id: itemId.slice(0, 256) }
  };
  const res = await dpopFetch(`${origins.subetha}/`, {
    method: 'POST', body: JSON.stringify(envelope), contentType: 'application/json', keyPair, credential, fetcher, now
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `subetha answered HTTP ${res.status}`);
  return data;
}

/**
 * Outlook "Follow up with cronly": schedules a job referencing the Outlook message item id;
 * message body is omitted unless `includeBody === true`.
 */
export async function scheduleOutlookFollowUp({
  itemId, subject = '', includeBody = false, bodyText = '', schedule, name,
  keyPair, credential, origins = OFFICE_ORIGINS, fetcher = fetch, now = () => Date.now()
}) {
  if (!itemId || typeof itemId !== 'string') throw new Error('Outlook itemId is required');
  if (!schedule || typeof schedule !== 'string') throw new Error('Cron schedule expression is required');
  const job = {
    name: String(name || `Follow up: ${subject || itemId}`).slice(0, 128),
    schedule: schedule.trim(),
    metadata: {
      source: 'outlook',
      item_id: itemId.slice(0, 256),
      subject: String(subject).slice(0, 256),
      ...(includeBody === true ? { body: String(bodyText).slice(0, 4096) } : {})
    }
  };
  const res = await dpopFetch(`${origins.cronly}/api/jobs`, {
    method: 'POST', body: JSON.stringify(job), contentType: 'application/json', keyPair, credential, fetcher, now
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `cronly answered HTTP ${res.status}`);
  return data;
}

/** Excel custom function `=DBA.BALANCE()` — reads the enrolled account balance in USD via DPoP. */
export async function excelDbaBalance({ keyPair, credential, origins = OFFICE_ORIGINS, fetcher = fetch, now = () => Date.now() }) {
  const res = await dpopFetch(`${origins.dba}/api/v1/account`, { method: 'GET', keyPair, credential, fetcher, now });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `DBA answered HTTP ${res.status}`);
  if (typeof data.balance_microdollars !== 'number') throw new Error('Missing balance_microdollars');
  return Number((data.balance_microdollars / 1_000_000).toFixed(6));
}

/** Excel custom function `=CRONLY.NEXTRUN(job)` — public read of a Cronly job's next run time. */
export async function excelCronlyNextRun(job, { origins = OFFICE_ORIGINS, fetcher = fetch } = {}) {
  const clean = String(job ?? '').trim();
  if (!SAFE_ID.test(clean)) throw new Error('Invalid Cronly job identifier');
  const res = await fetcher(`${origins.cronly}/api/public/jobs/${encodeURIComponent(clean)}`, { method: 'GET', headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `cronly answered HTTP ${res.status}`);
  return String(data.next_run || data.nextRun || '');
}

/** Excel custom function `=HASHBIN.URL(alias)` — resolves a public HashBin alias to its canonical URL. */
export async function excelHashbinUrl(alias, { origins = OFFICE_ORIGINS, fetcher = fetch } = {}) {
  const clean = String(alias ?? '').trim();
  if (!/^[a-zA-Z0-9._-]{1,128}$/.test(clean)) throw new Error('Invalid HashBin alias');
  const res = await fetcher(`${origins.hashbin}/api/aliases/${encodeURIComponent(clean)}`, { method: 'GET', headers: { Accept: 'application/json' } });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `hashbin answered HTTP ${res.status}`);
  if (typeof data.url === 'string' && data.url.startsWith('https://')) return data.url;
  if (typeof data.cid === 'string' && data.cid.length > 0) return `${origins.hashbin}/${encodeURIComponent(data.cid)}`;
  return `${origins.hashbin}/${encodeURIComponent(clean)}`;
}

/**
 * SharePoint Framework (SPFx) web parts core (STATUS B15 MS9 §14):
 * - HashBin page embed
 * - Cronly status board
 * - SubEtha live topic
 *
 * Security model (VX13 / MS9 §14):
 * SharePoint web parts execute on the tenant's `*.sharepoint.com` origin, which every web part
 * in that tenant shares. Therefore DBA treats `*.sharepoint.com` as a shared origin (warning on
 * approval in `packages/browser-sdk/frame/origins.js`), recommended grants are strictly read-only,
 * and approvals/gates happen ONLY on `https://devicebasedauth.org`.
 */

export const SPFX_ORIGINS = Object.freeze({
  dba: 'https://devicebasedauth.org',
  hashbin: 'https://hashbin.org',
  cronly: 'https://cronly.org',
  subetha: 'https://subetha.org'
});

/** Read-only recommended grants for shared-origin SharePoint web parts. */
export const SPFX_RECOMMENDED_GRANTS = Object.freeze([
  Object.freeze({ actions: ['hashbin:uploads:read'], resources: ['*'] }),
  Object.freeze({ actions: ['cronly:read'], resources: ['*'] }),
  Object.freeze({ actions: ['subetha:subscribe'], resources: ['*'] })
]);

const READ_ONLY_ACTIONS = new Set([
  'hashbin:uploads:read',
  'hashbin:aliases:read',
  'hashbin:balance:read',
  'hashbin:account:read',
  'cronly:read',
  'cronly:account:read',
  'subetha:subscribe',
  'subetha:account:read'
]);

const SAFE_SLUG = /^[A-Za-z0-9._-]{1,128}$/;
const SAFE_TOPIC = /^@[A-Za-z0-9._-]{1,64}\/[A-Za-z0-9._-]{1,64}$/;
const enc = new TextEncoder();

function b64u(input) {
  const bytes = typeof input === 'string' ? enc.encode(input) : new Uint8Array(input);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

/** Return true if `origin` is a tenant SharePoint shared origin (`https://*.sharepoint.com`). */
export function isSharePointOrigin(origin) {
  try {
    const u = new URL(String(origin));
    return u.protocol === 'https:' && (u.hostname === 'sharepoint.com' || u.hostname.endsWith('.sharepoint.com'));
  } catch {
    return false;
  }
}

/** Validate that grants requested from a SharePoint web part stay read-only unless explicitly allowed. */
export function validateSpfxGrants(grants, { allowWrite = false } = {}) {
  if (!Array.isArray(grants) || grants.length === 0) throw new Error('At least one grant is required');
  for (const grant of grants) {
    if (!grant || !Array.isArray(grant.actions) || grant.actions.length === 0) throw new Error('Each grant must list actions');
    for (const action of grant.actions) {
      if (!allowWrite && !READ_ONLY_ACTIONS.has(action)) {
        throw new Error(`SharePoint web parts run on a shared *.sharepoint.com origin; action "${action}" is not in the recommended read-only set`);
      }
    }
  }
  return true;
}

/** Build a DPoP proof for a SharePoint web part read-only request. */
export async function buildSpfxDpopProof({ keyPair, method = 'GET', url, credential, nonce, now = Date.now() }) {
  const { kty, crv, x, y } = await crypto.subtle.exportKey('jwk', keyPair.publicKey);
  const u = new URL(url);
  const payload = {
    jti: b64u(crypto.getRandomValues(new Uint8Array(16))),
    htm: method.toUpperCase(),
    htu: `${u.origin}${u.pathname}`,
    iat: Math.floor(now / 1000)
  };
  if (credential) payload.ath = b64u(new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(credential))));
  if (nonce) payload.nonce = nonce;
  const signingInput = `${b64u(JSON.stringify({ alg: 'ES256', typ: 'dpop+jwt', jwk: { kty, crv, x, y } }))}.${b64u(JSON.stringify(payload))}`;
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keyPair.privateKey, enc.encode(signingInput)));
  return `${signingInput}.${b64u(sig)}`;
}

async function spfxGet(url, { keyPair, credential, fetcher = fetch, now = () => Date.now() }) {
  const run = async nonce => {
    const proof = await buildSpfxDpopProof({ keyPair, method: 'GET', url, credential, nonce, now: now() });
    return fetcher(url, { method: 'GET', headers: { Authorization: `DPoP ${credential}`, DPoP: proof, Accept: 'application/json' } });
  };
  let res = await run();
  if (res.status === 401) {
    const nonce = res.headers?.get?.('DPoP-Nonce');
    if (nonce) res = await run(nonce);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/** HashBin Page Embed web part: resolve a safe sandboxed iframe descriptor for an alias or CID. */
export function buildHashbinEmbedConfig({ target, origins = SPFX_ORIGINS }) {
  const clean = String(target ?? '').trim();
  if (!SAFE_SLUG.test(clean)) throw new Error('Invalid HashBin alias or CID');
  return {
    src: `${origins.hashbin}/${encodeURIComponent(clean)}`,
    sandbox: 'allow-scripts',
    referrerPolicy: 'no-referrer',
    approvalOrigin: origins.dba
  };
}

/** Cronly Status Board web part: read-only job summary list. */
export async function loadCronlyStatusBoard({ keyPair, credential, origins = SPFX_ORIGINS, fetcher = fetch, now = () => Date.now() }) {
  const data = await spfxGet(`${origins.cronly}/api/jobs`, { keyPair, credential, fetcher, now });
  const jobs = Array.isArray(data.jobs) ? data.jobs : [];
  return jobs.map(j => ({
    id: String(j.id ?? ''),
    name: String(j.name ?? ''),
    enabled: Boolean(j.enabled),
    lastStatus: String(j.last_status ?? j.lastStatus ?? 'unknown'),
    nextRun: j.next_run ?? j.nextRun ?? null
  }));
}

/** SubEtha Live Topic web part: read-only topic polling returning sanitized plain-text items. */
export async function loadSubethaLiveTopic({ topic, since, keyPair, credential, origins = SPFX_ORIGINS, fetcher = fetch, now = () => Date.now() }) {
  const clean = String(topic ?? '').trim();
  if (!SAFE_TOPIC.test(clean)) throw new Error('Topic must look like @handle/topic');
  const qs = since ? `?since=${encodeURIComponent(String(since))}` : '';
  const data = await spfxGet(`${origins.subetha}/v1/topics/${encodeURIComponent(clean)}/messages${qs}`, { keyPair, credential, fetcher, now });
  const messages = Array.isArray(data.messages) ? data.messages : [];
  return {
    topic: clean,
    messages: messages.map(m => ({
      id: String(m.id ?? ''),
      timestamp: String(m.timestamp ?? m.created_at ?? ''),
      text: typeof m.text === 'string' ? m.text : JSON.stringify(m.payload ?? m.body ?? '')
    }))
  };
}

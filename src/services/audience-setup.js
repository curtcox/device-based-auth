/**
 * A site's own setup file (spec/audience-setup.md): the audience it wants registered and the DBA
 * accounts that may register it, published at a fixed path on the exact hostname. Whoever can
 * publish there controls the host, so naming an account there is the ownership proof.
 */
import { domainProofUrl } from './domain-proof.js';
import { ApiError, readJson } from '../utils/errors.js';
import { sha256b64u } from '../../packages/verify/src/jose.js';
import { FIRST_PARTY } from './first-party.js';
import { siteDiscovery } from './site-discovery.js';

export const SETUP_FORMAT = 'dba-audience/1';
export const SETUP_PATH = '/.well-known/dba-audience.json';
/** The audience members a setup file may set (as POST /api/v1/audiences takes them). */
export const SETUP_FIELDS = ['description', 'catalog', 'redirect_uris', 'revocation_webhook', 'accept_access_tokens', 'sign_in_gates', 'server_keys', 'connector', 'grantable_by', 'sign_in_subject'];
const MEMBERS = new Set(['format', 'hostname', 'accounts', 'link_url', 'audience']);
const MAX_BYTES = 65536;
const MAX_ACCOUNTS = 10;

/** The only URL DBA reads a hostname's setup file from. */
export function setupUrl(env, hostname) {
  return new URL(SETUP_PATH, domainProofUrl(env, hostname)).href;
}

/** Why a parsed file cannot be used, or null. The audience's values are checked by registration. */
function problem(file, hostname) {
  const extra = Object.keys(file).filter(k => !MEMBERS.has(k));
  if (file.format !== SETUP_FORMAT) return `format must be "${SETUP_FORMAT}"`;
  if (extra.length) return `unknown members: ${extra.slice(0, 5).join(', ').slice(0, 200)}`;
  if (file.hostname !== hostname) return `hostname must be "${hostname}"`;
  if (!Array.isArray(file.accounts) || file.accounts.length > MAX_ACCOUNTS || file.accounts.some(a => typeof a !== 'string' || !a || a.length > 128)) return `accounts must list at most ${MAX_ACCOUNTS} devicebasedauth.org account ids`;
  const audience = file.audience;
  if (!audience || typeof audience !== 'object' || Array.isArray(audience) || typeof audience.namespace !== 'string') return 'audience must be an object with a namespace';
  const unknown = Object.keys(audience).filter(k => k !== 'namespace' && !SETUP_FIELDS.includes(k));
  if (unknown.length) return `audience has unknown members: ${unknown.slice(0, 5).join(', ').slice(0, 200)}`;
  return null;
}

/**
 * Fetch and check a hostname's setup file, without following redirects.
 * @returns {Promise<{ url: string, file?: object, reason?: string, detail?: string }>}
 */
export async function fetchAudienceSetup(env, hostname) {
  const url = setupUrl(env, hostname);
  let response;
  try {
    response = await (env.DOMAIN_FETCH || fetch)(url, { redirect: 'manual', cache: 'no-store', headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(5000) });
  } catch { return { url, reason: 'unreachable' }; }
  if (!response.ok) {
    await response.body?.cancel();
    return { url, reason: response.status === 404 ? 'missing' : 'http_error' };
  }
  let file;
  try { file = await readJson(response, MAX_BYTES); } catch (error) {
    if (!(error instanceof ApiError)) return { url, reason: 'unreachable' };
    return { url, reason: 'invalid_document', detail: error.message };
  }
  const detail = problem(file, hostname);
  return detail ? { url, reason: 'invalid_document', detail } : { url, file };
}

/** Where someone connects their own account at this site: from its file (https, on its host), else known for DBA's own sites. */
export function linkUrl(name, file, env) {
  try {
    const url = new URL(file?.link_url);
    const host = name.replace(/:\d+$/, '');
    const local = env.ENVIRONMENT === 'local' && url.protocol === 'http:' && /(^|\.)localhost$/.test(url.hostname);
    if ((local || url.protocol === 'https:') && !url.username && !url.password && (url.hostname === host || url.hostname.endsWith(`.${host}`))) return url.href;
  } catch { /* none, or not a URL */ }
  const site = FIRST_PARTY.find(s => s.name === name);
  return site ? siteDiscovery(site, env).link_url : null;
}

/**
 * The file's catalog, with the gate policy the owner set on an action kept where the file does not
 * mention gates for it (`gates: null` removes it).
 */
export function keepOwnerGates(wanted, current) {
  if (!Array.isArray(wanted?.catalog)) return wanted;
  const gates = new Map((current.catalog || []).filter(e => e.gates).map(e => [e.action, e.gates]));
  return { ...wanted, catalog: wanted.catalog.map(e => e && typeof e === 'object' && e.gates === undefined && gates.has(e.action) ? { ...e, gates: gates.get(e.action) } : e) };
}

/** JSON with sorted keys, so members written in another order are not a difference. */
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).filter(k => value[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
  return JSON.stringify(value ?? null);
}
const same = (a, b) => canonical(a) === canonical(b);

/**
 * What applying `next` (checked values) to `current` changes: { field: { from, to } }, and for the
 * catalog { added, removed, changed }. The order of actions and of redirect URIs does not count.
 */
export function setupDifferences(current, next) {
  const out = {};
  for (const [field, to] of Object.entries(next)) {
    const from = current[field] ?? null;
    if (field === 'catalog') {
      const before = new Map((from || []).map(e => [e.action, e])); const after = new Map(to.map(e => [e.action, e]));
      const added = to.filter(e => !before.has(e.action)); const removed = (from || []).filter(e => !after.has(e.action));
      const changed = to.filter(e => before.has(e.action) && !same(before.get(e.action), e)).map(e => ({ action: e.action, from: before.get(e.action), to: e }));
      if (added.length || removed.length || changed.length) out.catalog = { added, removed, changed };
    } else if (field === 'redirect_uris' ? !same([...(from || [])].sort(), [...to].sort()) : !same(from, to ?? null)) out[field] = { from, to: to ?? null };
  }
  return out;
}

/** Names exactly these differences: applying them needs the digest of the ones that were shown. */
export const differencesDigest = differences => sha256b64u(canonical(differences));

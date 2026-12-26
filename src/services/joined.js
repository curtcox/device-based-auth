import { localJoinedSummary } from './joined-local.js';
import { joinedEndpoint } from './joined-local-origins.js';
import { assert } from '../utils/errors.js';
import { FIRST_PARTY, LEDGER_AUDIENCE, firstPartySiblings } from './first-party.js';
import { siteDiscovery } from './site-discovery.js';
import { activeSigner, issuerName } from './issuer.js';
import { signAccessToken } from '../../packages/verify/src/issuer.js';
import { randomId } from '../utils/ids.js';
import { MINUTE, DAY_SECONDS } from '../utils/time.js';

/** Every site that can be joined, built in: for looking a site up by name. What may be joined here is joinedSites(env). */
export const JOINED_SITES = [...FIRST_PARTY.filter(s => s.namespace !== 'dba'), LEDGER_AUDIENCE];
/** The sites this instance lets accounts join: its configured siblings and the ledger. */
export const joinedSites = env => [...firstPartySiblings(env), LEDGER_AUDIENCE];
export const JOINED_LIFETIME = 30 * DAY_SECONDS;
export const JOINED_CACHE_MS = MINUTE;

// Same-zone route fetches skip the target Worker. Keep other sites and local fixtures on HTTPS.
const siteFetch = (env, site) => env.ENVIRONMENT !== 'local' && site.namespace === 'tally' && env.TALLY?.fetch
  ? (url, init) => env.TALLY.fetch(new Request(url, init)) : fetch;

/** Operator-controlled account links follow the real local stack's origins in local mode. */
export function joinedSiteLinks(env, site) {
  const metadata = siteDiscovery(site);
  return { dashboard: joinedEndpoint(env, site, metadata.link_url), deposit: joinedEndpoint(env, site, metadata.deposit_url) };
}

/** Explicit, first-party, read-only service grants; no wildcard or caller-supplied grants. */
export function joinedGrants(sites, audiences, env) {
  const joinable = joinedSites(env);
  assert(Array.isArray(sites) && sites.length >= 1 && sites.length <= joinable.length && new Set(sites).size === sites.length, 'invalid_sites', `sites must list 1–${joinable.length} different first-party sites`);
  return sites.map(name => {
    const trusted = joinable.find(s => s.name === name);
    assert(trusted, 'invalid_sites', `Only ${joinable.map(s => s.name).join(', ')} may be joined`);
    const actions = trusted.catalog.filter(e => e.service === true).map(e => e.action);
    const current = audiences[name];
    assert(current?.first_party && current.accept_access_tokens && actions.every(action => current.catalog.some(e => e.action === action && e.service === true && !e.gates?.require)), 'service_unavailable', `${name} has not enabled read-only service credentials`, 409);
    return { actions };
  });
}

/** Mint a bearer token for a single sibling; never exposed by a public API. */
export async function joinedToken(env, account, record, audience, now = Date.now()) {
  assert(record.kind === 'service' && record.purpose === 'joined-view' && !record.revoked_at && record.exp * 1000 > now && record.aud.includes(audience), 'joined_paused', 'Enable balance sharing again', 409);
  const site = JOINED_SITES.find(s => s.name === audience);
  const iat = Math.floor(now / 1000);
  const grants = record.grants.map(g => ({ actions: g.actions.filter(a => a.startsWith(`${site.namespace}:`)) })).filter(g => g.actions.length);
  assert(grants.length && grants.every(g => g.actions.every(a => site.catalog.some(e => e.action === a && e.service === true))), 'invalid_service_grants', 'Service grants must be explicit read-only catalog actions', 403);
  return signAccessToken({ iss: issuerName(env), sub: record.device_id, acct: account, aud: [audience], cid: record.cid, jti: randomId('svc'), iat, nbf: iat, exp: Math.min(record.exp, iat + 300), ver: 1,
    svc: 'joined-view', device: { name: 'devicebasedauth.org joined view', kind: 'service' }, grants,
    status: { status_list: { uri: record.status.uri, idx: record.status.idx } } }, await activeSigner(env));
}

/** Only documented, bounded fields enter the cache; sibling data is untrusted. */
export function cleanSummary(body, site, env = {}) {
  const integer = (n, signed = false) => Number.isSafeInteger(n) && (signed || n >= 0);
  assert(body?.site === site && typeof body.account === 'string' && body.account.length <= 128 && ['active', 'paused', 'frozen', 'closed'].includes(body.status), 'invalid_summary', 'Invalid account summary', 502);
  const result = { site, account: body.account, handle: typeof body.handle === 'string' ? body.handle.slice(0, 100) : null, status: body.status };
  for (const field of ['balance_microdollars', 'held_microdollars', 'spent_today_microdollars', 'spent_month_microdollars']) {
    assert(integer(body[field], field === 'balance_microdollars'), 'invalid_summary', `Invalid ${field}`, 502); result[field] = body[field];
  }
  result.caps = {};
  for (const field of ['daily_microdollars', 'monthly_microdollars']) {
    const n = body.caps?.[field]; assert(n === null || integer(n), 'invalid_summary', 'Invalid caps', 502); result.caps[field] = n;
  }
  assert(typeof body.refundable === 'boolean' && typeof body.as_of === 'string' && body.as_of.length <= 40 && Number.isFinite(Date.parse(body.as_of)), 'invalid_summary', 'Invalid summary metadata', 502);
  result.refundable = body.refundable; result.as_of = body.as_of;
  // Use operator-controlled links; upstreams cannot inject scripts or cross-site deposit links.
  result.links = joinedSiteLinks(env, JOINED_SITES.find(s => s.name === site));
  return result;
}

/** Parse a bounded response body, including streamed/chunked bodies. */
export async function boundedJson(response, limit) {
  const reader = response.body?.getReader(); let text = ''; let size = 0;
  if (reader) {
    const decoder = new TextDecoder();
    try {
      for (;;) {
        const { done, value } = await reader.read(); if (done) break;
        size += value.byteLength; assert(size <= limit, 'invalid_summary', 'Sibling response exceeds its size limit', 502);
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
    } finally { await reader.cancel().catch(() => {}); }
  }
  return JSON.parse(text);
}

/**
 * Does the site's discovery document opt in to this service, and to spend reporting when asked?
 * A site may advertise its canonical summary address or the one this instance is configured to
 * call (joinedEndpoint): a sibling on another origin names itself there. Any other is refused.
 */
function assertServiceMetadata(env, metadata, site, { credentialSpend, service }) {
  const addresses = [site.summary_url, joinedEndpoint(env, site, site.summary_url)];
  assert(metadata.name === site.name && addresses.includes(metadata.summary_url) && Array.isArray(metadata.service_tokens) && metadata.service_tokens.includes(service), 'service_not_enabled', 'Service opt-in missing', 409);
  assert(!credentialSpend || (metadata.credential_spend_version === 1 && metadata.credential_spend_covers_recurring === true), 'service_not_enabled', 'Complete credential spend reporting is not deployed', 409);
}

/** No service token goes to an old deployment that might enroll and charge a synthetic device. */
export async function requireServiceOptIn(env, site, signal, { credentialSpend = false, service = 'joined-view' } = {}) {
  if (env.ENVIRONMENT === 'local' && (env.JOINED_STUBS === 'true' || env.JOINED_FETCH)) return;
  // An unreachable or failing site is an outage, not a missing opt-in: say so (J9 outage case).
  let response;
  try { response = await (env.JOINED_DISCOVERY_FETCH || siteFetch(env, site))(joinedEndpoint(env, site, `https://${site.name}/.well-known/dba-site.json`), { redirect: 'manual', signal }); }
  catch { assert(false, 'site_unavailable', `${site.name} is unreachable or timed out; try again later`, 503); }
  if (response.status >= 500) { await response.body?.cancel(); assert(false, 'site_unavailable', `${site.name} is unavailable (${response.status}); try again later`, 503); }
  try {
    if (!response.ok) { await response.body?.cancel(); assert(false, 'service_not_enabled', 'Discovery unavailable', 409); }
    const metadata = await boundedJson(response, 8192);
    assertServiceMetadata(env, metadata, site, { credentialSpend, service });
  } catch (error) {
    const localDetail = env.ENVIRONMENT === 'local' && env.LOCAL_JOINED_ORIGINS ? ` (${error.code || error.name})` : '';
    assert(false, 'service_not_enabled', `${site.name} has not deployed ${service} service support or its discovery is unavailable${localDetail}`, 409);
  }
}

/** Fetch one summary, with bounded body, no redirects and a three-second total timeout. */
export async function fetchJoinedSummary(env, account, record, site, now, { credentials = [] } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3000);
  try {
    await requireServiceOptIn(env, site, controller.signal, { credentialSpend: credentials.length > 0 });
    const token = await joinedToken(env, account, record, site.name, now);
    const fetcher = env.JOINED_FETCH || (env.ENVIRONMENT === 'local' && env.JOINED_STUBS === 'true' ? url => localJoinedSummary(account, url) : siteFetch(env, site));
    const url = new URL(joinedEndpoint(env, site, site.summary_url));
    if (credentials.length) url.searchParams.set('credentials', credentials.join(','));
    const response = await fetcher(url.href, { headers: { Authorization: `Bearer ${token}` }, redirect: 'manual', signal: controller.signal });
    const body = await boundedJson(response, 32768);
    if (response.status === 403 && body.code === 'account_not_linked') return { site: site.name, joined: false, reason: 'account_not_linked', link_url: joinedSiteLinks(env, site).dashboard, fetched_at: now };
    assert(response.ok, 'upstream_error', 'Sibling summary unavailable', 502);
    const summary = cleanSummary(body, site.name, env);
    if (credentials.length) {
      assert(credentials.length <= 32 && credentials.every(cid => /^crd_[A-Za-z0-9_-]{1,100}$/.test(cid)), 'invalid_summary', 'Invalid credential filter', 502);
      assert(body.credential_spend_version === 1 && body.credential_spend_month === new Date(now).toISOString().slice(0, 7) && Date.parse(body.as_of) >= now - 5 * MINUTE && Date.parse(body.as_of) <= now + MINUTE, 'invalid_summary', 'Current credential spend is unavailable', 502);
      summary.spent_month_by_credential = Object.fromEntries(credentials.map(cid => {
        const spent = body.spent_month_by_credential?.[cid];
        assert(Number.isSafeInteger(spent) && spent >= 0, 'invalid_summary', 'Missing or invalid credential spend', 502);
        return [cid, spent];
      }));
    }
    return { ...summary, joined: true, fetched_at: now };
  } catch (error) {
    return { site: site.name, error: controller.signal.aborted ? 'upstream_timeout' : error.code === 'service_not_enabled' ? 'service_not_enabled' : error.code === 'invalid_summary' || error instanceof SyntaxError ? 'invalid_summary' : 'upstream_error' };
  } finally { clearTimeout(timer); }
}

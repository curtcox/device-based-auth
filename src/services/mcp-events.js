/**
 * MCP Events on the /mcp/all gateway (task B17 VX4(c), todo/openai_integration.md §8 OA4):
 * advertises the J7 site event types a connector's grants may read, validates public HTTPS
 * callback URLs (and OpenAI-owned hosts for the ChatGPT client), performs Standard Webhooks
 * challenge/echo verification, and formats bounded untrusted-data deliveries (≤ 256 KiB).
 */
import { assert } from '../utils/errors.js';
import { randomId } from '../utils/ids.js';
import { knownClientByCimd } from '../auth/known-clients.js';
import { newWebhookSecret, signStandardWebhook } from '../../packages/verify/src/standard-webhooks.js';
import { DAY_SECONDS } from '../utils/time.js';

export const MCP_EVENT_MAX_BYTES = 256 * 1024;
export const MCP_SUB_MIN_TTL_S = 300;
export const MCP_SUB_DEFAULT_TTL_S = DAY_SECONDS;
export const MCP_SUB_MAX_TTL_S = 7 * DAY_SECONDS;
export const MAX_MCP_SUBSCRIPTIONS_PER_CONNECTOR = 8;
const CHALLENGE_TIMEOUT_MS = 5000;
const CHALLENGE_MAX_BYTES = 4096;
const OPENAI_HOSTS = ['openai.com', 'chatgpt.com'];

/**
 * Event types exposed by the gateway, mapped from the J7 EVENT_SOURCES catalog to the site and
 * read scopes that authorize subscribing. Each type is namespaced by site so identical J7 names
 * (balance.low, account.frozen, …) stay distinct across hashbin, cronly and subetha.
 */
export const MCP_EVENT_TYPES = Object.freeze([
  { type: 'hashbin.balance.low', site: 'hashbin.org', event: 'balance.low', scopes: ['hashbin:balance:read', 'hashbin:account:read'], description: 'Hashbin balance dropped below the alert threshold.' },
  { type: 'hashbin.balance.deposited', site: 'hashbin.org', event: 'balance.deposited', scopes: ['hashbin:balance:read', 'hashbin:account:read'], description: 'A deposit credited the Hashbin balance.' },
  { type: 'hashbin.account.frozen', site: 'hashbin.org', event: 'account.frozen', scopes: ['hashbin:balance:read', 'hashbin:account:read'], description: 'The Hashbin account was frozen.' },
  { type: 'hashbin.account.link_removed', site: 'hashbin.org', event: 'account.link_removed', scopes: ['hashbin:balance:read', 'hashbin:account:read'], description: 'Hashbin was unlinked from this DBA account.' },
  { type: 'hashbin.content.published', site: 'hashbin.org', event: 'content.published', scopes: ['hashbin:uploads:read'], description: 'New content was published to Hashbin.' },
  { type: 'hashbin.content.expiring', site: 'hashbin.org', event: 'content.expiring', scopes: ['hashbin:uploads:read'], description: 'Published Hashbin content is nearing expiry.' },
  { type: 'hashbin.alias.expiring', site: 'hashbin.org', event: 'alias.expiring', scopes: ['hashbin:aliases:read'], description: 'A Hashbin alias is nearing expiry.' },
  { type: 'cronly.balance.low', site: 'cronly.org', event: 'balance.low', scopes: ['cronly:account:read', 'cronly:read'], description: 'Cronly balance dropped below the alert threshold.' },
  { type: 'cronly.balance.deposited', site: 'cronly.org', event: 'balance.deposited', scopes: ['cronly:account:read', 'cronly:read'], description: 'A deposit credited the Cronly balance.' },
  { type: 'cronly.account.frozen', site: 'cronly.org', event: 'account.frozen', scopes: ['cronly:account:read', 'cronly:read'], description: 'The Cronly account was frozen.' },
  { type: 'cronly.account.link_removed', site: 'cronly.org', event: 'account.link_removed', scopes: ['cronly:account:read', 'cronly:read'], description: 'Cronly was unlinked from this DBA account.' },
  { type: 'cronly.run.finished', site: 'cronly.org', event: 'run.finished', scopes: ['cronly:read'], description: 'A Cronly job run completed.' },
  { type: 'cronly.run.failed', site: 'cronly.org', event: 'run.failed', scopes: ['cronly:read'], description: 'A Cronly job run failed.' },
  { type: 'subetha.balance.low', site: 'subetha.us', event: 'balance.low', scopes: ['subetha:account:read', 'subetha:subscribe'], description: 'Subetha balance dropped below the alert threshold.' },
  { type: 'subetha.balance.deposited', site: 'subetha.us', event: 'balance.deposited', scopes: ['subetha:account:read', 'subetha:subscribe'], description: 'A deposit credited the Subetha balance.' },
  { type: 'subetha.account.frozen', site: 'subetha.us', event: 'account.frozen', scopes: ['subetha:account:read', 'subetha:subscribe'], description: 'The Subetha account was frozen.' },
  { type: 'subetha.account.link_removed', site: 'subetha.us', event: 'account.link_removed', scopes: ['subetha:account:read', 'subetha:subscribe'], description: 'Subetha was unlinked from this DBA account.' },
  { type: 'subetha.endpoint.failed', site: 'subetha.us', event: 'endpoint.failed', scopes: ['subetha:subscribe'], description: 'A Subetha delivery endpoint failed.' }
]);

const EVENT_MAP = new Map(MCP_EVENT_TYPES.map(e => [e.type, e]));
const visibleEvent = ({ type, site, event, description }) => ({ type, site, event, description, untrustedData: true });

/** Event types this connector record's grants may subscribe to (server/discover, events/list). */
export function gatewayEvents(record) {
  const granted = new Set(record.grants.flatMap(g => g.actions));
  return MCP_EVENT_TYPES.filter(e => record.aud.includes(e.site) && e.scopes.some(s => granted.has(s))).map(visibleEvent);
}

/**
 * Validate requested event types against a connector record's audiences and granted actions.
 * Returns { ok: true, types } or { ok: false, code, message, missing?, granted? }.
 */
export function checkEventGrants(record, rawTypes) {
  if (!Array.isArray(rawTypes) || rawTypes.length < 1 || rawTypes.length > 20 || !rawTypes.every(t => typeof t === 'string')) {
    return { ok: false, code: 'invalid_events', message: 'events must list 1–20 event type names' };
  }
  const types = [...new Set(rawTypes)];
  const unknown = types.filter(t => !EVENT_MAP.has(t));
  if (unknown.length) return { ok: false, code: 'invalid_events', message: `Unknown event type(s): ${unknown.join(', ')}` };
  const granted = record.grants.flatMap(g => g.actions);
  const missingSites = [];
  const missingScopes = new Set();
  for (const type of types) {
    const def = EVENT_MAP.get(type);
    if (!record.aud.includes(def.site)) {
      if (!missingSites.includes(def.site)) missingSites.push(def.site);
      missingScopes.add(def.scopes[0]);
      continue;
    }
    if (!def.scopes.some(s => granted.includes(s))) missingScopes.add(def.scopes[0]);
  }
  if (missingSites.length && !missingScopes.size) {
    return { ok: false, code: 'site_not_connected', message: `This connection does not reach ${missingSites.join(', ')}` };
  }
  if (missingScopes.size) {
    const missing = [...missingScopes];
    return { ok: false, code: 'insufficient_scope', message: `This connection does not allow ${missing.join(', ')}`, missing, granted };
  }
  return { ok: true, types };
}

function isPrivateIpv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b, c, d] = m.slice(1).map(Number);
  if ([a, b, c, d].some(n => n > 255)) return true;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

function isBlockedHost(host) {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.arpa')) return true;
  if (h.startsWith('[') && h.endsWith(']')) return true; // Reject IPv6 literal destinations.
  if (isPrivateIpv4(h)) return true;
  if (!h.includes('.')) return true;
  return false;
}

const isOpenAiHost = host => {
  const h = host.toLowerCase().replace(/\.$/, '');
  return OPENAI_HOSTS.some(domain => h === domain || h.endsWith(`.${domain}`));
};

/**
 * Validate an MCP Events callback URL: public HTTPS on the default port (local mode also accepts
 * http on localhost/127.0.0.1 for local tests). ChatGPT's client is restricted to OpenAI hosts.
 */
export function cleanEventCallbackUrl(value, { env, clientId } = {}) {
  let u;
  try { u = new URL(String(value ?? '')); } catch { assert(false, 'invalid_url', 'url must be an absolute URL'); }
  assert(!u.username && !u.password && !u.hash, 'invalid_url', 'url cannot contain credentials or a fragment');
  assert(u.href.length <= 2048, 'invalid_url', 'url must be at most 2048 characters');
  const localLoopback = env?.ENVIRONMENT === 'local' && u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (!localLoopback) {
    assert(u.protocol === 'https:', 'invalid_url', 'url must use https');
    assert(!u.port, 'invalid_url', 'url must use the default https port');
    assert(!isBlockedHost(u.hostname), 'invalid_url', 'url must point to a public hostname');
    if (knownClientByCimd(clientId)?.id === 'chatgpt') {
      assert(isOpenAiHost(u.hostname), 'invalid_url', 'ChatGPT event callbacks must use an openai.com or chatgpt.com host');
    }
  }
  return u.href;
}

/** Validate an optional flat event filter object (at most 8 keys, short string values). */
export function cleanEventFilter(filter) {
  if (filter === undefined || filter === null) return {};
  assert(typeof filter === 'object' && !Array.isArray(filter), 'invalid_filter', 'filter must be an object');
  const entries = Object.entries(filter);
  assert(entries.length <= 8, 'invalid_filter', 'filter may have at most 8 keys');
  const clean = {};
  for (const [k, v] of entries) {
    assert(/^[a-z0-9_]{1,32}$/.test(k), 'invalid_filter', 'filter keys must be lowercase identifiers (1–32 chars)');
    assert(typeof v === 'string' && v.length >= 1 && v.length <= 128, 'invalid_filter', `filter.${k} must be a non-empty string (≤ 128 chars)`);
    clean[k] = v;
  }
  return clean;
}

/** Validate an optional client-supplied whsec_ secret, or generate a fresh 32-byte one. */
export function cleanEventSecret(secret) {
  if (secret === undefined || secret === null) return { secret: newWebhookSecret(), generated: true };
  assert(typeof secret === 'string' && secret.startsWith('whsec_'), 'invalid_secret', 'secret must start with whsec_');
  let raw;
  try { raw = Uint8Array.from(atob(secret.slice(6)), c => c.charCodeAt(0)); } catch { assert(false, 'invalid_secret', 'secret must be whsec_ followed by base64'); }
  assert(raw.length >= 24 && raw.length <= 64, 'invalid_secret', 'secret must decode to 24–64 bytes');
  return { secret, generated: false };
}

/** Validate subscription lifetime in seconds (5 minutes to 7 days; default 24 hours). */
export function cleanEventTtl(ttl) {
  if (ttl === undefined || ttl === null) return MCP_SUB_DEFAULT_TTL_S;
  assert(Number.isInteger(ttl) && ttl >= MCP_SUB_MIN_TTL_S && ttl <= MCP_SUB_MAX_TTL_S, 'invalid_ttl', `ttl_seconds must be an integer from ${MCP_SUB_MIN_TTL_S} to ${MCP_SUB_MAX_TTL_S}`);
  return ttl;
}

async function readBounded(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const dec = new TextDecoder();
  let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + dec.decode();
    text += dec.decode(value, { stream: true });
    if (text.length > limit) { await reader.cancel().catch(() => {}); return null; }
  }
}

/**
 * Send the Standard Webhooks-signed challenge/echo POST to prove the callback controls `url` and
 * verifies `secret` before the subscription is stored. Never follows redirects.
 */
export async function sendSubscriptionChallenge(env, { id, url, secret, now = Date.now() }) {
  const challenge = randomId('chl', 24);
  const body = JSON.stringify({ type: 'mcp.subscription.challenge', subscription_id: id, challenge });
  const headers = await signStandardWebhook({ secret, id: randomId('msg', 16), timestamp: Math.floor(now / 1000), body });
  const fetcher = env.MCP_EVENTS_FETCH || env.GATEWAY_FETCH || fetch;
  try {
    const response = await fetcher(url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(CHALLENGE_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'devicebasedauth.org-mcp-events/1', 'X-MCP-Subscription-Id': id, ...headers },
      body
    });
    const text = await readBounded(response, CHALLENGE_MAX_BYTES);
    if (response.status < 200 || response.status >= 300) return { ok: false, reason: `callback answered HTTP ${response.status}` };
    if (text === null) return { ok: false, reason: 'challenge response exceeded 4 KiB' };
    let parsed;
    try { parsed = JSON.parse(text); } catch { return { ok: false, reason: 'challenge response was not JSON' }; }
    if (parsed?.challenge !== challenge) return { ok: false, reason: 'challenge echo did not match' };
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error?.name === 'TimeoutError' ? 'callback timed out' : 'callback could not be reached' };
  }
}

/**
 * Deliver one MCP event signed per Standard Webhooks with `X-MCP-Subscription-Id`. Enforces the
 * 256 KiB payload ceiling by downgrading oversize payloads to a reference-only envelope.
 */
export async function deliverMcpEvent(env, subscription, secret, event, { now = Date.now(), id = randomId('msg', 16) } = {}) {
  const envelope = {
    type: event.type,
    site: event.site,
    event: event.event,
    cursor: event.cursor ?? id,
    occurred_at: event.occurred_at ?? new Date(now).toISOString(),
    untrusted_data: true,
    summary: event.summary ?? {},
    ...(event.ref ? { ref: event.ref } : {})
  };
  let body = JSON.stringify(envelope);
  if (new TextEncoder().encode(body).length > MCP_EVENT_MAX_BYTES) {
    body = JSON.stringify({
      type: envelope.type, site: envelope.site, event: envelope.event,
      cursor: envelope.cursor, occurred_at: envelope.occurred_at,
      untrusted_data: true, truncated: true,
      ...(envelope.ref ? { ref: envelope.ref } : {})
    });
  }
  const headers = await signStandardWebhook({ secret, id, timestamp: Math.floor(now / 1000), body });
  const fetcher = env.MCP_EVENTS_FETCH || env.GATEWAY_FETCH || fetch;
  try {
    const response = await fetcher(subscription.url, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(CHALLENGE_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'devicebasedauth.org-mcp-events/1', 'X-MCP-Subscription-Id': subscription.id, ...headers },
      body
    });
    try { await response.body?.cancel(); } catch { /* ignore */ }
    return { ok: response.status >= 200 && response.status < 300, status: response.status, id, truncated: body.includes('"truncated":true') };
  } catch (error) {
    return { ok: false, status: 0, id, error: error?.name === 'TimeoutError' ? 'timeout' : 'network_error' };
  }
}

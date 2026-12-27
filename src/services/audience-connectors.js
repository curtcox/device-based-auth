/**
 * Connectors for registered audiences (^thirdparty-connectors, spec/credential.md §6d): a site
 * that registered its audience can name its own MCP server (`connector: { mcp_url,
 * default_actions }` on the audience), and MCP clients then connect to it with devicebasedauth.org
 * as the authorization server, getting the same connector record, consent screen, monthly limits
 * and Revoke as the first-party sites. The site verifies the tokens offline
 * (`acceptConnectorTokens: true`), like hashbin.org does.
 */
import { assert } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { connectorSite } from './connectors.js';
import { MINUTE } from '../utils/time.js';

/** At most this many default actions; an MCP client that asks for none gets these. */
const CONNECTOR_DEFAULTS_MAX = 20;

/**
 * Check an audience's `connector` member: an https MCP URL on the audience's own host (or a
 * subdomain of it, which the domain's owner controls too), without query or fragment, and the
 * catalog actions a client gets when it asks for none. null removes it.
 */
export function cleanAudienceConnector(input, name, namespace, catalog) {
  if (input === null) return null;
  assert(input && typeof input === 'object' && !Array.isArray(input), 'invalid_connector', 'connector must be { mcp_url, default_actions } or null');
  for (const key of Object.keys(input)) assert(['mcp_url', 'default_actions'].includes(key), 'invalid_connector', `connector.${key} is not a connector member (mcp_url, default_actions)`);
  let url;
  try { url = new URL(String(input.mcp_url ?? '')); } catch { url = null; }
  assert(url && url.protocol === 'https:' && !url.search && !url.hash && !url.username && !url.password && !url.port && String(input.mcp_url).length <= 512,
    'invalid_connector', 'connector.mcp_url must be an https URL without port, query or fragment, at most 512 characters');
  assert(url.hostname === name || url.hostname.endsWith(`.${name}`), 'invalid_connector', `connector.mcp_url must be on ${name} or a subdomain of it`);
  const offered = new Set((catalog || []).map(e => e.action).filter(a => a !== `${namespace}:session`));
  const defaults = input.default_actions;
  assert(Array.isArray(defaults) && defaults.length >= 1 && defaults.length <= CONNECTOR_DEFAULTS_MAX && defaults.every(a => offered.has(a)) && new Set(defaults).size === defaults.length,
    'invalid_connector', `connector.default_actions must list 1–${CONNECTOR_DEFAULTS_MAX} different actions from the catalog (not ${namespace}:session)`);
  return { mcp_url: url.href, default_actions: [...defaults] };
}

/** The site an audience's connector presents: shaped like a first-party site, marked third_party. */
function audienceSite(audience) {
  return { name: audience.name, namespace: audience.namespace, description: audience.description || audience.name, catalog: audience.catalog || [], default_actions: audience.connector.default_actions, third_party: true };
}

// Per environment: MCP URL -> { site, until }. A registry read at most once a minute per isolate.
const caches = new WeakMap();

/**
 * The site whose MCP URL this is: a configured first-party site, else a registered audience that
 * declared it (looked up in the registry, cached for a minute). null for anything else.
 */
export async function findConnectorSite(resource, env, now = Date.now()) {
  const first = connectorSite(resource, env);
  if (first || typeof resource !== 'string' || !resource.startsWith('https://') || resource.length > 512) return first;
  let cache = caches.get(env);
  if (!cache) { cache = new Map(); caches.set(env, cache); }
  let hit = cache.get(resource);
  if (!hit || hit.until <= now) {
    const found = await rpc(env.REGISTRY, 'global', 'connector-site', { url: resource });
    hit = { site: found.audience?.connector ? audienceSite(found.audience) : null, until: now + MINUTE };
    if (cache.size >= 1000) cache.delete(cache.keys().next().value);
    cache.set(resource, hit);
  }
  return hit.site;
}

/**
 * The same for a resource that an identity provider's administrator typed (an ID-JAG's): a trailing
 * slash, the host's letter case and a default port make no difference.
 */
export async function siteOfResource(resource, env) {
  let url;
  try { url = new URL(resource); } catch { return null; }
  if (url.search || url.hash || url.username || url.password) return null;
  const plain = url.href.replace(/\/$/, '');
  return await findConnectorSite(plain, env) ?? findConnectorSite(`${plain}/`, env);
}

/** Forget cached lookups (an audience changed its connector on this isolate; tests). */
export function clearConnectorSiteCache(env) { caches.delete(env); }


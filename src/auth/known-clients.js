import { assert } from '../utils/errors.js';

/**
 * Known AI and integration clients (task B17 VX6, todo/vendor_integrations.md §4): data only.
 * A known client is shown on the consent page by name with what it is, and its redirect patterns
 * are pinned: a CIMD document at a known URL that lists another redirect is refused. Any other
 * client still works through CIMD or DCR, shown as unverified.
 *
 * `cimd`: the client's Client ID Metadata Document URL (its client_id). `redirects`: exact URLs,
 * or "loopback" (http on localhost/127.0.0.1/[::1], any port). `refresh`: rotate (default) or
 * stable. `binding`: none, or a client-certificate CA (ChatGPT, behind the chatgpt_mtls flag).
 */
export const KNOWN_CLIENTS = Object.freeze([
  { id: 'claude', name: 'Claude', vendor: 'Anthropic', cimd: 'https://claude.ai/oauth/mcp-oauth-client-metadata', redirects: ['https://claude.ai/api/mcp/auth_callback'], refresh: 'rotate', binding: 'none', consent: 'Claude (claude.ai, Claude Desktop and mobile, Cowork) will use this site as a connector.' },
  { id: 'claude-code', name: 'Claude Code', vendor: 'Anthropic', cimd: 'https://claude.ai/oauth/claude-code-client-metadata', redirects: ['loopback'], refresh: 'rotate', binding: 'none', consent: 'Claude Code on your computer will use this site as an MCP server.' },
  { id: 'chatgpt', name: 'ChatGPT', vendor: 'OpenAI', cimd: 'https://chatgpt.com/oauth/client.json', redirects: ['https://chatgpt.com/connector_platform_oauth_redirect'], refresh: 'stable', binding: 'client-certificate', consent: 'ChatGPT (chat, Work and dots) will use this site through its connector.' },
  { id: 'codex', name: 'Codex', vendor: 'OpenAI', redirects: ['loopback'], refresh: 'rotate', binding: 'none', consent: 'Codex on your computer will use this site as an MCP server.' },
  { id: 'antigravity', name: 'Antigravity', vendor: 'Google', cimd: 'https://antigravity.google/oauth/client-metadata.json', redirects: ['https://antigravity.google/oauth-callback'], refresh: 'rotate', binding: 'none', consent: 'Antigravity (Google\'s agent IDE and CLI) will use this site as a connector.' },
  { id: 'gemini-cli', name: 'Gemini CLI', vendor: 'Google', redirects: ['loopback'], refresh: 'rotate', binding: 'none', consent: 'Gemini CLI on your computer will use this site as an MCP server.' },
  { id: 'dba-cli', name: 'dba CLI', vendor: 'devicebasedauth.org', cimd: 'https://devicebasedauth.org/clients/dba-cli.json', redirects: ['loopback'], refresh: 'rotate', binding: 'none', consent: 'The dba command-line tool on your computer.' }
]);

/** The known client whose CIMD URL this is, or undefined. */
export function knownClientByCimd(url) { return KNOWN_CLIENTS.find(c => c.cimd === url); }

/** Loopback hosts are interchangeable and their port is ignored (RFC 8252 §7.3; Claude Code, Codex). */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
export function isLoopback(url) { return url.protocol === 'http:' && LOOPBACK.has(url.hostname); }

/**
 * Does a presented redirect URI match one registered? Exact match, or both loopback with the same
 * path and query, any port and any of the loopback host names.
 */
export function redirectMatches(registered, presented) {
  if (registered === presented) return true;
  let a; let b;
  try { a = new URL(registered); b = new URL(presented); } catch { return false; }
  return isLoopback(a) && isLoopback(b) && a.pathname === b.pathname && a.search === b.search && !b.hash && !b.username && !b.password;
}

/** Are a known client's pinned redirects satisfied by these registered ones? */
export function redirectsAllowedFor(known, redirects) {
  return redirects.every(r => known.redirects.some(p => p === 'loopback' ? (() => { try { return isLoopback(new URL(r)); } catch { return false; } })() : p === r));
}

/**
 * Redirect URIs a public client may register: https without a fragment, or http on a loopback
 * address for native apps (RFC 8252 §7.3).
 */
export function cleanRedirectUri(value) {
  let url;
  try { url = new URL(String(value)); } catch { assert(false, 'invalid_redirect_uri', 'Each redirect_uri must be an absolute URL'); }
  assert(!url.hash && !url.username && !url.password, 'invalid_redirect_uri', 'redirect_uris may not carry a fragment or credentials');
  assert(url.protocol === 'https:' || isLoopback(url), 'invalid_redirect_uri', 'redirect_uris must use https, or http on localhost / 127.0.0.1 / [::1]');
  assert(url.href.length <= 512, 'invalid_redirect_uri', 'redirect_uris must be at most 512 characters');
  return url.href;
}

/**
 * The gateway connector (task B17 VX8, todo/anthropic_integration.md §6, AN3/OA3): one MCP
 * endpoint, `/mcp/all`, for people who want a single connector instead of one per site. Its tools
 * are the sites' own, flat (`hashbin_balance`, `cronly_run_job`, `subetha_publish`), generated from
 * their catalogs in spec/tools/ (gateway-tools.js), plus composite tools only DBA can answer.
 *
 * A call is proxied to the site's own `/mcp` with a 5-minute token for that one site, minted from
 * the caller's connector record, so each site still sees its own audience and enforces its own
 * grants and spend caps. The caller is a connector record: through an OAuth access token whose
 * resource is the gateway (any MCP client), or an agent key `dbag_…` (VX9) bound to one.
 */
import { randomId } from '../utils/ids.js';
import { signJws, decodeJws, verifyJws } from '../../packages/verify/src/jose.js';
import { activeSigner, issuerName, jwks } from './issuer.js';
import { verifyToken } from '../auth/tokens.js';
import { FIRST_PARTY, firstPartySiblings } from './first-party.js';
import { siteDiscovery } from './site-discovery.js';
import { joinedEndpoint } from './joined-local-origins.js';
import { connectorToken, connectorMtlsCa } from './connectors.js';
import { describeWebsites } from './app-websites.js';
import { clientCertFromRequest, clientCertMatchesCa } from '../../packages/verify/src/client-cert.js';
import { GATEWAY_SITE_TOOLS } from './gateway-tools.js';
import { BALANCE_CARD_URI, CRONLY_TIMELINE_URI, HASHBIN_PREVIEW_URI, QUOTE_CARD_URI, toolUiMeta } from './mcp-apps.js';

const GATEWAY_TOKEN_SECONDS = 3600;
/** Site tokens the gateway mints for one call (the J3 pattern). */
const GATEWAY_SITE_TOKEN_SECONDS = 300;
/** Results larger than this are refused, below Claude's 150,000-character tool-result limit. */
const GATEWAY_RESULT_CHARS = 120_000;
const SITE_TIMEOUT_MS = 30_000;
export const AGENT_KEY_PREFIX = 'dbag_';
/** The refresh-token slot a gateway connection uses on its connector record. */
export const GATEWAY_SLOT = 'gateway';

export const gatewayResource = env => `${env.APP_ORIGIN}/mcp/all`;
export const gatewayMetadataUrl = env => `${env.APP_ORIGIN}/.well-known/oauth-protected-resource/mcp/all`;

const read = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
/** Tools only the gateway can answer; free of site calls. */
export const COMPOSITE_TOOLS = Object.freeze([
  { name: 'explain_setup', title: 'Explain setup', invoking: 'Inspecting connected sites and grants…', invoked: 'Connection setup loaded', description: 'What this connection can do: the sites it reaches, the actions granted on each, the websites it may register apps for (app_websites), when it expires, and the sites it does not reach yet (connect them again through the consent screen, or ask the owner for a wider agent key).', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: read, third_party_content: [] },
  { name: 'quote_plan', title: 'Quote a plan', ui_resource: QUOTE_CARD_URI, invoking: 'Quoting plan across connected sites…', invoked: 'Plan quote ready', description: 'Before acting, price a planned sequence of gateway tool calls (up to 10 steps: { tool, arguments }) without doing any of them: each step\'s gateway fee, the site\'s own price where the site can quote that tool without side effects (dry run), each site\'s balance against its total, and steps this connection may not call. Costs one gateway call per step the sites are asked to quote.', inputSchema: { type: 'object', properties: { steps: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'object', properties: { tool: { type: 'string', description: 'A tool name from this gateway\'s tools/list' }, arguments: { type: 'object', description: 'The arguments the call would take' } }, required: ['tool'], additionalProperties: false } } }, required: ['steps'], additionalProperties: false }, annotations: { ...read, openWorldHint: true }, third_party_content: [] },
  { name: 'joined_balances', title: 'Joined balances', ui_resource: BALANCE_CARD_URI, invoking: 'Checking balances across connected sites…', invoked: 'Joined balances loaded', description: 'Every reached site\'s balance in one answer: calls each site\'s own balance tool this connection is granted (one gateway call each) and lists the sites it could not ask, with why.', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, annotations: { ...read, openWorldHint: true }, third_party_content: [] }
]);

/** The sites' balance tools a record may call: reached and with every scope the tool needs. */
export function balanceTools(record) {
  const granted = new Set(record.grants.flatMap(g => g.actions));
  return GATEWAY_SITE_TOOLS.filter(t => t.tool === 'balance' && record.aud.includes(t.site) && t.scopes.every(s => granted.has(s)));
}

/** A site tool's result as data: its structured content, else its text parsed as JSON, else the text. */
function resultData(result) {
  if (result.structuredContent !== undefined) return result.structuredContent;
  const text = (result.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
  try { return JSON.parse(text); } catch { return text; }
}

/**
 * joined_balances: each callable balance tool, in parallel, and why the other sites were not
 * asked (not reached, no balance tool, or the scope not granted). The caller has paid one
 * gateway_call per tool called.
 */
export async function joinedBalances(env, account, record, tools = balanceTools(record), options) {
  const answers = await Promise.all(tools.map(t => callSiteTool(env, account, record, { tool: t, args: {} }, options)));
  const sites = firstPartySiblings(env).map(s => s.name);
  const asked = tools.map((t, i) => ({ site: t.site, ...(answers[i].isError ? { error: resultData(answers[i])?.error ?? 'error' } : { balance: resultData(answers[i]) }) }));
  const why = site => !record.aud.includes(site) ? 'not connected' : !GATEWAY_SITE_TOOLS.some(t => t.site === site && t.tool === 'balance') ? 'the site has no balance tool' : 'balance read not granted';
  return { sites: asked, not_asked: sites.filter(n => !tools.some(t => t.site === n)).map(site => ({ site, reason: why(site) })) };
}

const SIBLING_UI_RESOURCE = Object.freeze({
  cronly_list_jobs: CRONLY_TIMELINE_URI,
  cronly_upcoming: CRONLY_TIMELINE_URI,
  cronly_recent_runs: CRONLY_TIMELINE_URI,
  cronly_get_run: CRONLY_TIMELINE_URI,
  hashbin_get_content: HASHBIN_PREVIEW_URI,
  hashbin_list_uploads: HASHBIN_PREVIEW_URI,
  hashbin_list_aliases: HASHBIN_PREVIEW_URI
});

const listed = tool => {
  const { name, title, description, inputSchema, outputSchema, annotations, site } = tool;
  const ui_resource = tool.ui_resource || SIBLING_UI_RESOURCE[name];
  const _meta = toolUiMeta(ui_resource ? { ...tool, ui_resource } : tool);
  return {
    name, title, description, inputSchema, ...(outputSchema ? { outputSchema } : {}), annotations: { title, ...annotations },
    ...(site || name === 'joined_balances' || name === 'quote_plan' ? { execution: { taskSupport: 'optional' } } : {}),
    ...(_meta ? { _meta } : {})
  };
};

/** tools/list for a record: the composite tools and every tool of the sites it reaches. */
export function gatewayTools(record) {
  return [...COMPOSITE_TOOLS, ...GATEWAY_SITE_TOOLS.filter(t => record.aud.includes(t.site))].map(listed);
}

/** The composite tool's answer. */
export function explainSetup(record, env) {
  const sites = firstPartySiblings(env);
  return {
    client: record.client_name ?? record.device?.name, expires_at: record.exp,
    sites: record.aud.map(site => ({ site, actions: record.grants.flatMap(g => g.actions).filter(a => a.startsWith(`${sites.find(s => s.name === site)?.namespace}:`)) })),
    // Where hashbin_register_app may put apps.
    ...describeWebsites(record.grants),
    not_connected: sites.map(s => s.name).filter(n => !record.aud.includes(n))
  };
}

/**
 * Recommended permission policies per host, generated from the annotations (VX9: AN5, OA5, MS10,
 * GO7): reads run without asking, destructive tools always ask, other writes follow the host's
 * default.
 * @param {'managed-agents'|'responses'|'codex'|'foundry'|'adk'|'agents-api'} host
 */
export function gatewayPolicy(host) {
  const tools = [...COMPOSITE_TOOLS, ...GATEWAY_SITE_TOOLS];
  const kind = t => t.annotations.readOnlyHint ? 'read' : t.annotations.destructiveHint ? 'destructive' : 'write';
  const names = k => tools.filter(t => kind(t) === k).map(t => t.name);
  if (host === 'managed-agents') return { host, tools: Object.fromEntries(tools.map(t => [t.name, { read: 'always_allow', write: 'auto', destructive: 'always_ask' }[kind(t)]])) };
  if (host === 'responses') return { host, require_approval: { never: { tool_names: names('read') } } };
  if (host === 'codex') return { host, enabled_tools: [...names('read'), ...names('write')], note: 'Destructive tools are left out; add them to enabled_tools to allow them.' };
  if (host === 'foundry') return { host, allowed_tools: [...names('read'), ...names('write')], require_approval: { never: names('read'), always: [...names('write'), ...names('destructive')] } };
  if (host === 'adk') return { host, tool_filter: names('read'), write_tools: names('write'), destructive_tools: names('destructive'), note: 'Pass tool_filter to McpToolset for read-only agents; add write_tools explicitly when needed.' };
  // OpenAI's Agents API has no per-tool approval setting on an MCP tool, only allowed_tools.
  if (host === 'agents-api') return { host, allowed_tools: [...names('read'), ...names('write')], note: 'The Agents API has no per-tool approval setting, so destructive tools are left out; add them to allowed_tools to allow them.' };
  return null;
}

/** Sign the gateway's own access token (an at+jwt naming the connector record). */
export async function signGatewayToken(env, account, record, clientId) {
  const signer = await activeSigner(env); const now = Math.floor(Date.now() / 1000);
  const exp = Math.min(record.exp, now + GATEWAY_TOKEN_SECONDS);
  const ca = connectorMtlsCa(env, clientId);
  const token = await signJws({ typ: 'at+jwt', kid: signer.kid }, { iss: issuerName(env), sub: account, aud: gatewayResource(env), client_id: clientId.slice(0, 512), cid: record.cid, ...(ca ? { cnf: { ca } } : {}), iat: now, exp, jti: randomId('gtk') }, signer.key);
  return { token, expires_in: exp - now };
}

/**
 * Who calls the gateway: { account, cid, client?, mtls_ca? } for a gateway access token,
 * { account, cid, key } for an agent key (its hash is checked against the record), or null.
 * When a gateway token carries `cnf.ca` (VX6/OA1 §6.3), the request must present a verified
 * mTLS client certificate chained to that CA.
 */
export async function gatewayCaller(env, header, request) {
  if (!header?.startsWith('Bearer ')) return null;
  const token = header.slice(7).trim();
  if (token.startsWith(AGENT_KEY_PREFIX)) {
    const data = await verifyToken(token, AGENT_KEY_PREFIX, env.TOKEN_SIGNING_KEY, 2048);
    return data && typeof data.a === 'string' && typeof data.c === 'string' ? { account: data.a, cid: data.c, key: token } : null;
  }
  let p;
  try {
    const { header: h } = decodeJws(token);
    const key = h.typ === 'at+jwt' ? jwks(env).keys.find(k => k.kid === h.kid) : null;
    p = key ? (await verifyJws(token, key)).payload : null;
  } catch { p = null; }
  if (!p || p.iss !== issuerName(env) || p.aud !== gatewayResource(env) || !(p.exp > Date.now() / 1000) || typeof p.sub !== 'string' || typeof p.cid !== 'string') return null;
  if (p.cnf?.ca !== undefined) {
    if (!clientCertMatchesCa(clientCertFromRequest(request), p.cnf.ca)) return null;
    return { account: p.sub, cid: p.cid, client: p.client_id, mtls_ca: p.cnf.ca };
  }
  return { account: p.sub, cid: p.cid, client: p.client_id };
}

/** Read at most `limit` characters of a response body (null when it is longer). */
async function boundedText(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return '';
  const decoder = new TextDecoder(); let text = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value, { stream: true });
    if (text.length > limit) { await reader.cancel().catch(() => {}); return null; }
  }
}

/** The JSON-RPC message in a Streamable HTTP answer (plain JSON, or the last SSE `data:` event). */
function rpcMessage(text, type) {
  if (!type.includes('text/event-stream')) return JSON.parse(text);
  const events = text.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5).trim()).filter(Boolean);
  return JSON.parse(events.at(-1));
}

const failure = message => ({ content: [{ type: 'text', text: JSON.stringify({ error: message }) }], isError: true });

/** A site's MCP result as it came, or an error result that says what was wrong with its answer. */
async function siteAnswer(site, response) {
  const text = await boundedText(response, GATEWAY_RESULT_CHARS + 4096);
  if (text === null) return failure(`${site.name} answered with more than ${GATEWAY_RESULT_CHARS} characters; ask for less (a narrower query or a smaller page)`);
  if (!response.ok) {
    const wwwAuth = (response.status === 401 || response.status === 403) ? response.headers.get('WWW-Authenticate') : null;
    return wwwAuth ? { ...failure(`${site.name} answered HTTP ${response.status}`), _meta: { 'mcp/www_authenticate': [wwwAuth] } } : failure(`${site.name} answered HTTP ${response.status}`);
  }
  let message;
  try { message = rpcMessage(text, response.headers.get('Content-Type') || ''); } catch { return failure(`${site.name} answered something that is not an MCP message`); }
  if (message?.error) return failure(`${site.name}: ${String(message.error.message ?? 'error').slice(0, 500)}`);
  if (!message?.result || JSON.stringify(message.result).length > GATEWAY_RESULT_CHARS) return failure(`${site.name}'s result is missing or larger than ${GATEWAY_RESULT_CHARS} characters`);
  return message.result;
}

/**
 * Call one site tool for a record: a 5-minute token for that site, one JSON-RPC tools/call to its
 * MCP URL, and the site's result as it came (or an error result the client can show). `meta`
 * goes in the call's `_meta` (the J8 dry run: gateway-quote.js).
 */
export async function callSiteTool(env, account, record, { tool, args, meta }, { timeoutMs = SITE_TIMEOUT_MS, signal } = {}) {
  const site = FIRST_PARTY.find(s => s.name === tool.site);
  // The gateway already verified any inbound mTLS CA binding; internal gateway -> site calls do not forward client certs.
  const token = await connectorToken(env, account, record, site.name, { lifetime: GATEWAY_SITE_TOKEN_SECONDS, bindCa: false });
  const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  try {
    const response = await (env.GATEWAY_FETCH || fetch)(joinedEndpoint(env, site, siteDiscovery(site).mcp_url), {
      method: 'POST', redirect: 'manual', signal: controller.signal,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool.tool, arguments: args, ...(meta ? { _meta: meta } : {}) } })
    });
    return await siteAnswer(site, response);
  } catch (error) {
    if (signal?.aborted) return failure('Task was cancelled');
    return failure(error?.name === 'AbortError' ? `${site.name} did not answer within ${timeoutMs / 1000} seconds` : `${site.name} could not be reached`);
  } finally { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); }
}

export { GATEWAY_SITE_TOOLS };

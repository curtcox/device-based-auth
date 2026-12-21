/**
 * What the gateway's JSON-RPC handlers (gateway.js, gateway-tasks.js, gateway-events.js) share:
 * replies, how a caller proves its connection to its account, and the answers for a caller that
 * lacks a token or an action.
 */
import { ApiError } from '../utils/errors.js';
import { digest } from '../auth/tokens.js';
import { scopeChallenge, stepUpScope } from '../auth/step-up.js';
import { CONNECTOR_SITES } from '../services/connectors.js';
import { gatewayMetadataUrl } from '../services/gateway.js';

export const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const answer = body => new Response(JSON.stringify({ jsonrpc: '2.0', ...body }), { headers: JSON_HEADERS });

export const rpcReply = (id, result) => answer({ id, result });
export const rpcError = (id, code, message, data) => answer({ id, error: { code, message, ...(data ? { data } : {}) } });
export const methodNotFound = id => rpcError(id, -32601, 'Method not found');
/** A tool's own failure: the call worked, the tool says why it could not do it. */
export const toolError = (id, error) => rpcReply(id, { content: [{ type: 'text', text: JSON.stringify(error) }], isError: true });

/** Every site action a connection can be granted (the sites' catalogs, less their sessions). */
const GRANTABLE = new Set(CONNECTOR_SITES.flatMap(({ site }) => site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`)));

export const unauthorized = (env, presented) => new Response(JSON.stringify({ error: 'Authentication required', code: 'auth_required' }), { status: 401, headers: { ...JSON_HEADERS, 'WWW-Authenticate': `Bearer resource_metadata="${gatewayMetadataUrl(env)}"${presented ? ', error="invalid_token"' : ''}` } });

/** What the account checks a caller's connection by: its agent key's hash, or its OAuth client's. */
export async function callerProof(caller) {
  return { cid: caller.cid, ...(caller.key ? { key_hash: await digest(caller.key) } : { client: await digest(caller.client) }) };
}

/** A JSON-RPC message's params, or none when they are not an object. */
export const paramsOf = ({ params }) => params && typeof params === 'object' && !Array.isArray(params) ? params : {};

/** Send an OAuth client's owner back to consent for the actions `what` lacks. */
export function askForScope(env, what, { missing = [], granted = [] }) {
  return scopeChallenge({ metadata: gatewayMetadataUrl(env), scope: stepUpScope(granted, missing), description: `${what} needs ${missing.join(', ')}`, headers: { 'Access-Control-Allow-Origin': '*' } });
}

/**
 * The answer to an account's refusal every tool call treats alike: no valid connection, an action
 * the connection lacks, or a site it does not reach. Undefined for anything else.
 */
export function connectionRefusal(env, caller, id, error, toolName) {
  if (!(error instanceof ApiError)) return undefined;
  if (error.status === 401) return unauthorized(env, true);
  if (error.code === 'site_not_connected') return toolError(id, { error: error.message, code: error.code });
  if (error.code !== 'insufficient_scope') return undefined;
  const { missing = [], granted = [] } = error.details ?? {};
  // An OAuth client can send the owner back to consent for what is missing, if it can be
  // granted at all; an agent key or an action no connection can hold gets a tool error.
  const grantable = missing.every(a => GRANTABLE.has(a));
  if (!caller.key && grantable) return askForScope(env, toolName, { missing, granted });
  const why = grantable ? `${error.message}; create an agent key that includes ${missing.join(', ')}` : `${toolName} is not available through devicebasedauth.org (it needs ${missing.join(', ')}, which only the site itself grants)`;
  return toolError(id, { error: why, code: 'insufficient_scope', missing });
}

/** A refusal of the caller's input or balance as a JSON-RPC error; anything else is thrown on. */
export function requestRefusal(id, error) {
  if (!(error instanceof ApiError) || error.status >= 500) throw error;
  return rpcError(id, error.status === 402 ? -32002 : -32602, error.message, { code: error.code });
}

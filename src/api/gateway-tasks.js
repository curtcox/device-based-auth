/**
 * MCP Tasks JSON-RPC handlers on POST /mcp/all (STATUS B17 VX8; MCP 2025-11-25 Tasks):
 * task-augmented `tools/call` plus `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`.
 */
import { ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { digest } from '../auth/tokens.js';
import { scopeChallenge, stepUpScope } from '../auth/step-up.js';
import { CONNECTOR_SITES } from '../services/connectors.js';
import { gatewayMetadataUrl } from '../services/gateway.js';
import { planSteps } from '../services/gateway-quote.js';
import { TASK_COMPOSITE_TOOLS, TASK_ID, cleanTaskRequest } from '../services/mcp-tasks.js';

const JSON_HEADERS = { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' };
const rpcReply = (id, result) => new Response(JSON.stringify({ jsonrpc: '2.0', id, result }), { headers: JSON_HEADERS });
const rpcError = (id, code, message, data) => new Response(JSON.stringify({ jsonrpc: '2.0', id, error: { code, message, ...(data ? { data } : {}) } }), { headers: JSON_HEADERS });
const GRANTABLE = new Set(CONNECTOR_SITES.flatMap(({ site }) => site.catalog.map(e => e.action).filter(a => a !== `${site.namespace}:session`)));

export const GATEWAY_TASK_METHODS = new Set(['tasks/get', 'tasks/result', 'tasks/list', 'tasks/cancel']);

async function authArgs(caller) {
  return { cid: caller.cid, ...(caller.key ? { key_hash: await digest(caller.key) } : { client: await digest(caller.client) }) };
}

function handleError(env, caller, message, error, unauthorized, toolName) {
  if (error instanceof ApiError && error.status === 401) return unauthorized(env, true);
  if (error instanceof ApiError && error.code === 'insufficient_scope') {
    const { missing = [], granted = [] } = error.details ?? {};
    if (!caller.key && missing.every(a => GRANTABLE.has(a))) {
      return scopeChallenge({ metadata: gatewayMetadataUrl(env), scope: stepUpScope(granted, missing), description: `${toolName} needs ${missing.join(', ')}`, headers: { 'Access-Control-Allow-Origin': '*' } });
    }
    const why = missing.every(a => GRANTABLE.has(a)) ? `${error.message}; create an agent key that includes ${missing.join(', ')}` : `${toolName} is not available through devicebasedauth.org (it needs ${missing.join(', ')}, which only the site itself grants)`;
    return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: why, code: 'insufficient_scope', missing }) }], isError: true });
  }
  if (error instanceof ApiError && error.code === 'site_not_connected') return rpcReply(message.id, { content: [{ type: 'text', text: JSON.stringify({ error: error.message, code: error.code }) }], isError: true });
  if (error instanceof ApiError && error.status === 402) return rpcError(message.id, -32002, error.message, { code: error.code });
  if (error instanceof ApiError && error.status < 500) return rpcError(message.id, -32602, error.message, { code: error.code });
  throw error;
}

/** Handle a task-augmented `tools/call` (`params.task` present) on POST /mcp/all. */
export async function handleGatewayTaskCall(env, caller, message, siteTool, unauthorized) {
  const name = message.params?.name;
  if (!siteTool && !TASK_COMPOSITE_TOOLS.has(name)) {
    return rpcError(message.id, -32601, `Task execution is not supported for tool ${name}`, { code: 'task_not_supported' });
  }
  const args = message.params?.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return rpcError(message.id, -32602, 'arguments must be an object');
  try {
    const { ttl } = cleanTaskRequest(message.params.task);
    const steps = name === 'quote_plan' ? planSteps(args) : undefined;
    const identity = await authArgs(caller);
    const created = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-create', {
      account: caller.account, ...identity, tool: name, args, ...(steps ? { steps } : {}), ttl
    });
    return rpcReply(message.id, created);
  } catch (error) {
    return handleError(env, caller, message, error, unauthorized, name);
  }
}

/** Handle `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel` on POST /mcp/all. */
export async function handleGatewayTaskMethod(env, caller, message, unauthorized) {
  const params = message.params && typeof message.params === 'object' && !Array.isArray(message.params) ? message.params : {};
  try {
    const identity = await authArgs(caller);
    if (message.method === 'tasks/list') {
      if (params.cursor !== undefined && (typeof params.cursor !== 'string' || !TASK_ID.test(params.cursor))) {
        return rpcError(message.id, -32602, 'cursor must be a taskId', { code: 'invalid_cursor' });
      }
      const listed = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-list', { ...identity, cursor: params.cursor, price: price('read') });
      return rpcReply(message.id, listed);
    }
    if (typeof params.taskId !== 'string' || !TASK_ID.test(params.taskId)) {
      return rpcError(message.id, -32602, 'taskId is required', { code: 'invalid_task_id' });
    }
    if (message.method === 'tasks/get') {
      const task = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-get', { ...identity, taskId: params.taskId, price: price('read') });
      return rpcReply(message.id, task);
    }
    if (message.method === 'tasks/cancel') {
      const task = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-cancel', { ...identity, taskId: params.taskId });
      return rpcReply(message.id, task);
    }
    if (message.method === 'tasks/result') {
      const outcome = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-result', { ...identity, taskId: params.taskId, price: price('read') });
      if (outcome.pending) return rpcError(message.id, -32004, 'Task is still working; poll tasks/get until completed', { code: 'task_not_ready', task: outcome.task });
      if (outcome.cancelled) return rpcError(message.id, -32602, 'Task was cancelled', { code: 'task_cancelled', task: outcome.task });
      if (outcome.error) return rpcError(message.id, outcome.error.code ?? -32000, outcome.error.message || 'Task failed');
      return rpcReply(message.id, outcome.result);
    }
  } catch (error) {
    return handleError(env, caller, message, error, unauthorized);
  }
  return rpcError(message.id, -32601, 'Method not found');
}

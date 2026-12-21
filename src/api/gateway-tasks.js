/**
 * MCP Tasks JSON-RPC handlers on POST /mcp/all (task B17 VX8; MCP 2025-11-25 Tasks):
 * task-augmented `tools/call` plus `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel`.
 */
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { planSteps } from '../services/gateway-quote.js';
import { TASK_COMPOSITE_TOOLS, TASK_ID, cleanTaskRequest } from '../services/mcp-tasks.js';
import { callerProof, connectionRefusal, paramsOf, requestRefusal, rpcError, rpcReply } from './gateway-rpc.js';

/** Handle a task-augmented `tools/call` (`params.task` present) on POST /mcp/all. */
export async function handleGatewayTaskCall(env, caller, message, siteTool) {
  const name = message.params?.name;
  if (!siteTool && !TASK_COMPOSITE_TOOLS.has(name)) {
    return rpcError(message.id, -32601, `Task execution is not supported for tool ${name}`, { code: 'task_not_supported' });
  }
  const args = message.params?.arguments ?? {};
  if (typeof args !== 'object' || Array.isArray(args)) return rpcError(message.id, -32602, 'arguments must be an object');
  try {
    const { ttl } = cleanTaskRequest(message.params.task);
    const steps = name === 'quote_plan' ? planSteps(args) : undefined;
    const created = await rpc(env.ACCOUNTS, caller.account, 'mcp-task-create', {
      account: caller.account, ...await callerProof(caller), tool: name, args, ...(steps ? { steps } : {}), ttl
    });
    return rpcReply(message.id, created);
  } catch (error) {
    return connectionRefusal(env, caller, message.id, error, name) ?? requestRefusal(message.id, error);
  }
}

function resultReply(id, outcome) {
  if (outcome.pending) return rpcError(id, -32004, 'Task is still working; poll tasks/get until completed', { code: 'task_not_ready', task: outcome.task });
  if (outcome.cancelled) return rpcError(id, -32602, 'Task was cancelled', { code: 'task_cancelled', task: outcome.task });
  if (outcome.error) return rpcError(id, outcome.error.code ?? -32000, outcome.error.message || 'Task failed');
  return rpcReply(id, outcome.result);
}

// Methods about one task: (env, account, id, ask) => Response, where `ask` names the task and proves the caller's connection.
const ONE_TASK = {
  'tasks/get': async (env, account, id, ask) => rpcReply(id, await rpc(env.ACCOUNTS, account, 'mcp-task-get', { ...ask, price: price('read') })),
  'tasks/cancel': async (env, account, id, ask) => rpcReply(id, await rpc(env.ACCOUNTS, account, 'mcp-task-cancel', ask)),
  'tasks/result': async (env, account, id, ask) => resultReply(id, await rpc(env.ACCOUNTS, account, 'mcp-task-result', { ...ask, price: price('read') }))
};

export const GATEWAY_TASK_METHODS = new Set(['tasks/list', ...Object.keys(ONE_TASK)]);

/** Handle `tasks/get`, `tasks/result`, `tasks/list`, `tasks/cancel` on POST /mcp/all. */
export async function handleGatewayTaskMethod(env, caller, message) {
  const { id, method } = message;
  const { cursor, taskId } = paramsOf(message);
  const known = value => typeof value === 'string' && TASK_ID.test(value);
  try {
    const identity = await callerProof(caller);
    if (method === 'tasks/list') {
      if (cursor !== undefined && !known(cursor)) return rpcError(id, -32602, 'cursor must be a taskId', { code: 'invalid_cursor' });
      return rpcReply(id, await rpc(env.ACCOUNTS, caller.account, 'mcp-task-list', { ...identity, cursor, price: price('read') }));
    }
    if (!known(taskId)) return rpcError(id, -32602, 'taskId is required', { code: 'invalid_task_id' });
    return await ONE_TASK[method](env, caller.account, id, { ...identity, taskId });
  } catch (error) {
    return connectionRefusal(env, caller, id, error) ?? requestRefusal(id, error);
  }
}

/**
 * MCP Tasks for long gateway calls on POST /mcp/all (task B17 VX8; MCP 2025-11-25 Tasks):
 * clients may augment a gateway `tools/call` with `params.task` to receive a task handle
 * immediately while the upstream site call runs asynchronously (up to 240 s), then poll with
 * `tasks/get`, fetch the outcome with `tasks/result`, enumerate with `tasks/list`, or abort with
 * `tasks/cancel`.
 */
import { assert } from '../utils/errors.js';
import { MINUTE } from '../utils/time.js';

export const TASK_ID = /^mtask_[0-9A-Za-z]{8,32}$/;
export const DEFAULT_TASK_TTL_MS = 5 * MINUTE;
export const MIN_TASK_TTL_MS = 10_000;
export const MAX_TASK_TTL_MS = 15 * MINUTE;
export const TASK_POLL_INTERVAL_MS = 1000;
/** Site call deadline inside a gateway task (matches Claude's 240 s tool timeout). */
export const TASK_SITE_TIMEOUT_MS = 4 * MINUTE;
/** How long `tasks/result` waits for an in-flight task before answering task_not_ready. */
export const TASK_RESULT_WAIT_MS = 25_000;
export const MAX_MCP_TASKS_PER_CONNECTOR = 20;
export const TASK_PAGE_SIZE = 50;
export const TERMINAL_TASK_STATUSES = Object.freeze(new Set(['completed', 'failed', 'cancelled']));
export const RELATED_TASK_META = 'io.modelcontextprotocol/related-task';
/** Composite tools that call upstream sites and therefore support task execution. */
export const TASK_COMPOSITE_TOOLS = Object.freeze(new Set(['joined_balances', 'quote_plan']));

/** Validate `params.task` on a task-augmented `tools/call` and return `{ ttl }`. */
export function cleanTaskRequest(value) {
  assert(value && typeof value === 'object' && !Array.isArray(value), 'invalid_task', 'params.task must be an object');
  if (value.ttl === undefined || value.ttl === null) return { ttl: DEFAULT_TASK_TTL_MS };
  assert(Number.isSafeInteger(value.ttl) && value.ttl > 0, 'invalid_task', 'params.task.ttl must be a positive integer (milliseconds)');
  return { ttl: Math.min(Math.max(value.ttl, MIN_TASK_TTL_MS), MAX_TASK_TTL_MS) };
}

/** Public MCP 2025-11-25 Task object shaped from a stored `mcptask:` row. */
export function visibleTask(row) {
  return {
    taskId: row.id,
    status: row.status,
    ...(row.status_message ? { statusMessage: row.status_message } : {}),
    createdAt: new Date(row.created_at).toISOString(),
    lastUpdatedAt: new Date(row.updated_at).toISOString(),
    ttl: row.ttl,
    pollInterval: TASK_POLL_INTERVAL_MS
  };
}

/** Attach the MCP `io.modelcontextprotocol/related-task` metadata to a tool result. */
export function withRelatedTaskMeta(result, taskId) {
  const base = result && typeof result === 'object' ? result : { content: [], isError: true };
  return { ...base, _meta: { ...(base._meta && typeof base._meta === 'object' ? base._meta : {}), [RELATED_TASK_META]: { taskId } } };
}

/** Short status message extracted from a tool error result. */
export function errorMessageOf(result) {
  const text = (result?.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ').trim();
  if (text) {
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed?.error === 'string' && parsed.error.trim()) return parsed.error.trim().slice(0, 200);
    } catch { /* plain text */ }
    return text.slice(0, 200);
  }
  return 'Tool returned an error';
}

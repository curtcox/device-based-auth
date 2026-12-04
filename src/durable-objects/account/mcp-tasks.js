import { assert } from '../../utils/errors.js';
import { randomId } from '../../utils/ids.js';
import { price } from '../../utils/pricing.js';
import { charge } from '../ledger.js';
import { GATEWAY_SITE_TOOLS, balanceTools, callSiteTool, joinedBalances } from '../../services/gateway.js';
import { planOutline, quotePlan } from '../../services/gateway-quote.js';
import {
  MAX_MCP_TASKS_PER_CONNECTOR, TASK_PAGE_SIZE, TASK_RESULT_WAIT_MS, TASK_SITE_TIMEOUT_MS,
  TERMINAL_TASK_STATUSES, errorMessageOf, visibleTask, withRelatedTaskMeta
} from '../../services/mcp-tasks.js';

const TASK_PREFIX = 'mcptask:';

function usable(record, { client, key_hash }, now) {
  if (!record || record.purpose !== 'connector' || record.revoked_at || record.exp * 1000 <= now) return false;
  return key_hash ? record.agent_key?.hash === key_hash : !record.agent_key && record.client === client;
}

async function chargeConnector(tx, record, cid, kind, amount, now) {
  const cap = record.agent_key?.cap ?? null;
  let spend = null;
  if (cap !== null && amount) {
    const month = new Date(now).toISOString().slice(0, 7);
    spend = record.agent_key.spend?.month === month ? record.agent_key.spend : { month, microdollars: 0 };
    assert(spend.microdollars + amount <= cap, 'agent_key_cap_reached', `This agent key has spent ${spend.microdollars} of its ${cap} µ$ cap for ${month}; raise the cap or wait for next month`, 402);
  }
  const paid = amount ? await charge(tx, { kind, amount, aggregate: true }, now) : { charged: 0 };
  if (spend && paid.charged) {
    record.agent_key = { ...record.agent_key, spend: { month: spend.month, microdollars: spend.microdollars + paid.charged } };
    await tx.put(`cred:${cid}`, record);
  }
  return paid.charged;
}

const structuredResult = data => ({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data, isError: false });

function waitUpTo(promise, ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  let timer;
  return Promise.race([
    promise.catch(() => {}),
    new Promise(resolve => { timer = setTimeout(resolve, ms); })
  ]).finally(() => clearTimeout(timer));
}

/**
 * MCP Tasks for long gateway calls (STATUS B17 VX8; MCP 2025-11-25 Tasks). Mixed into AccountDO.
 * Running the upstream site call inside AccountDO.background() keeps the task alive past the HTTP
 * response (up to TASK_SITE_TIMEOUT_MS), lets `tasks/cancel` abort the fetch immediately, and lets
 * `tasks/result` await an in-flight call even across Worker isolates.
 */
export class AccountMcpTasks {
  mcpTaskMap() { return (this.mcpTasks ??= new Map()); }

  /**
   * Create and start a task-augmented gateway `tools/call`: checks grants, active-task cap and
   * balance atomically, stores `mcptask:<id>`, schedules expiry pruning, and runs the site call
   * in the background.
   */
  async op_mcp_task_create({ account, cid, client, key_hash, tool, args = {}, steps, ttl }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    const siteTool = GATEWAY_SITE_TOOLS.find(t => t.name === tool) || null;
    const prepared = await this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      if (siteTool) {
        const granted = record.grants.flatMap(g => g.actions);
        const reaches = record.aud.includes(siteTool.site);
        const missing = reaches ? siteTool.scopes.filter(a => !granted.includes(a)) : siteTool.scopes;
        assert(reaches || missing.length, 'site_not_connected', `This connection does not reach ${siteTool.site}; connect it through the consent screen first`, 403);
        assert(!missing.length, 'insufficient_scope', `This connection does not allow ${missing.join(', ')}`, 403, { missing, granted });
      }
      let liveCount = 0;
      for (const existing of (await tx.list({ prefix: TASK_PREFIX })).values()) {
        if (existing.cid === cid && existing.expires_at > now) liveCount++;
      }
      assert(liveCount < MAX_MCP_TASKS_PER_CONNECTOR, 'too_many_tasks', `At most ${MAX_MCP_TASKS_PER_CONNECTOR} live tasks per connection; wait for existing tasks to finish or expire`, 409);

      let plan = null; let balTools = null; let chargeKind = 'gateway_call'; let chargeAmount = price('gateway_call');
      if (!siteTool && tool === 'joined_balances') {
        balTools = balanceTools(record);
        chargeKind = balTools.length ? 'gateway_call' : 'read';
        chargeAmount = price('read') + price('gateway_call') * balTools.length;
      } else if (!siteTool && tool === 'quote_plan') {
        plan = planOutline(record, steps);
        chargeKind = plan.toAsk.length ? 'gateway_call' : 'read';
        chargeAmount = price('read') + price('gateway_call') * plan.toAsk.length;
      }
      await chargeConnector(tx, record, cid, chargeKind, chargeAmount, now);
      const id = randomId('mtask', 16);
      const row = {
        id, cid, tool, status: 'working', status_message: `Running ${tool}`,
        created_at: now, updated_at: now, ttl, expires_at: now + ttl
      };
      await tx.put(`${TASK_PREFIX}${id}`, row);
      await this.scheduleWake(tx, row.expires_at);
      return { record, row, plan, balTools };
    });

    const { record, row, plan, balTools } = prepared;
    const controller = new AbortController();
    const run = async () => {
      const options = { timeoutMs: TASK_SITE_TIMEOUT_MS, signal: controller.signal };
      let outcome;
      try {
        if (siteTool) {
          outcome = { result: await callSiteTool(this.env, account, record, siteTool, args, undefined, options) };
        } else if (tool === 'joined_balances') {
          outcome = { result: structuredResult(await joinedBalances(this.env, account, record, balTools, options)) };
        } else {
          const quoted = await quotePlan(this.env, account, record, plan, options);
          outcome = { result: structuredResult({ ...quoted, quote_cost_microdollars: price('read') + price('gateway_call') * plan.toAsk.length }) };
        }
      } catch (error) {
        outcome = { error: { code: -32000, message: String(error?.message || 'Task execution failed').slice(0, 500) } };
      }
      if (controller.signal.aborted) return;
      const doneAt = Date.now();
      await this.tx(async tx => {
        const current = await tx.get(`${TASK_PREFIX}${row.id}`);
        if (!current || TERMINAL_TASK_STATUSES.has(current.status)) return;
        const failed = Boolean(outcome.error || outcome.result?.isError);
        const next = {
          ...current,
          status: failed ? 'failed' : 'completed',
          status_message: outcome.error ? outcome.error.message.slice(0, 200) : outcome.result?.isError ? errorMessageOf(outcome.result) : undefined,
          updated_at: doneAt,
          ...(outcome.result ? { result: outcome.result } : {}),
          ...(outcome.error ? { error: outcome.error } : {})
        };
        await tx.put(`${TASK_PREFIX}${row.id}`, next);
      });
    };

    const done = run().finally(() => { this.mcpTaskMap().delete(row.id); });
    this.mcpTaskMap().set(row.id, { cid, controller, done });
    this.background(done);
    return { task: visibleTask(row) };
  }

  /** Retrieve the current state of one live task owned by this connector (charged `read`). */
  async op_mcp_task_get({ cid, client, key_hash, taskId, price: readPrice }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      const row = await tx.get(`${TASK_PREFIX}${taskId}`);
      assert(row && row.cid === cid && row.expires_at > now, 'not_found', 'Task not found or expired', 404);
      if (readPrice) await chargeConnector(tx, record, cid, 'read', readPrice, now);
      return visibleTask(row);
    });
  }

  /** List live tasks owned by this connector (charged `read`). */
  async op_mcp_task_list({ cid, client, key_hash, cursor, price: readPrice }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    return this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      if (readPrice) await chargeConnector(tx, record, cid, 'read', readPrice, now);
      const mine = [];
      for (const row of (await tx.list({ prefix: TASK_PREFIX })).values()) {
        if (row.cid === cid && row.expires_at > now) mine.push(row);
      }
      mine.sort((a, b) => a.created_at - b.created_at || a.id.localeCompare(b.id));
      const start = cursor ? mine.findIndex(r => r.id > cursor) : 0;
      const slice = start < 0 ? [] : mine.slice(start, start + TASK_PAGE_SIZE);
      const hasMore = start >= 0 && start + TASK_PAGE_SIZE < mine.length;
      return { tasks: slice.map(visibleTask), ...(hasMore ? { nextCursor: slice.at(-1).id } : {}) };
    });
  }

  /** Cancel a non-terminal task owned by this connector (free; prepaid by task creation). */
  async op_mcp_task_cancel({ cid, client, key_hash, taskId }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    const updated = await this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      const row = await tx.get(`${TASK_PREFIX}${taskId}`);
      assert(row && row.cid === cid && row.expires_at > now, 'not_found', 'Task not found or expired', 404);
      assert(!TERMINAL_TASK_STATUSES.has(row.status), 'task_terminal', `Cannot cancel task in terminal status ${row.status}`, 409);
      const next = { ...row, status: 'cancelled', status_message: 'Cancelled by caller', updated_at: now };
      await tx.put(`${TASK_PREFIX}${taskId}`, next);
      return next;
    });
    this.mcpTaskMap().get(taskId)?.controller.abort();
    return visibleTask(updated);
  }

  /**
   * Fetch a task's final result (charged `read`). If the task is still working in this object,
   * waits up to `wait_ms` for it to finish before answering `pending: true`.
   */
  async op_mcp_task_result({ cid, client, key_hash, taskId, price: readPrice, wait_ms = TASK_RESULT_WAIT_MS }, now) {
    await this.op_rate_limit({ id: cid, limit: 120 }, now);
    let row = await this.tx(async tx => {
      const record = await tx.get(`cred:${cid}`);
      assert(usable(record, { client, key_hash }, now), 'invalid_token', 'This connection was revoked or has expired', 401);
      const found = await tx.get(`${TASK_PREFIX}${taskId}`);
      assert(found && found.cid === cid && found.expires_at > now, 'not_found', 'Task not found or expired', 404);
      if (readPrice) await chargeConnector(tx, record, cid, 'read', readPrice, now);
      return found;
    });
    if (row.status === 'working' && this.mcpTaskMap().has(taskId)) {
      await waitUpTo(this.mcpTaskMap().get(taskId).done, Math.min(wait_ms, TASK_RESULT_WAIT_MS));
      const refreshed = await this.storage.get(`${TASK_PREFIX}${taskId}`);
      if (refreshed) row = refreshed;
    }
    if (row.status === 'working' || row.status === 'input_required') return { pending: true, task: visibleTask(row) };
    if (row.status === 'cancelled') return { cancelled: true, task: visibleTask(row) };
    if (row.error && !row.result) return { error: row.error };
    return { result: withRelatedTaskMeta(row.result, row.id) };
  }
}

/** Delete and abort every MCP task bound to a revoked connector record. */
export async function cancelConnectorTasks(tx, cid, tasksMap) {
  if (tasksMap) {
    for (const entry of tasksMap.values()) {
      if (entry.cid === cid) entry.controller.abort();
    }
  }
  const drop = [];
  for (const [key, row] of await tx.list({ prefix: TASK_PREFIX })) {
    if (row?.cid === cid) drop.push(key);
  }
  if (drop.length) await tx.delete(drop);
  return drop.length;
}

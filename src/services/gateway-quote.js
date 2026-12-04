/**
 * quote_plan, the gateway's composite quote (STATUS B17 VX8, AN3; todo/joined_accounts.md §15):
 * an agent that plans before acting prices a sequence of gateway tool calls without doing any of
 * them, and gets one answer: DBA's own fee per step, each site's price where the site can quote
 * that tool, each site's balance against its total, and the steps this connection may not call.
 *
 * Sites are asked through the J8 dry run over MCP (spec/conventions.md): a `tools/call` whose
 * `_meta` carries DRY_RUN_META, answered without side effects with the same quote `?dry_run=1`
 * gives over HTTP. It is sent only to tools whose catalog says `dry_run: true`, because a site
 * that does not know the convention would ignore the meta and run the call for real.
 */
import { price } from '../utils/pricing.js';
import { assert } from '../utils/errors.js';
import { GATEWAY_SITE_TOOLS } from './gateway-tools.js';
import { balanceTools, callSiteTool } from './gateway.js';

export const DRY_RUN_META = 'org.devicebasedauth/dry_run';
export const QUOTE_MAX_STEPS = 10;
const safe = n => Number.isSafeInteger(n) && n >= 0;

/** The steps from quote_plan's arguments, checked: [{ tool, arguments }]. */
export function planSteps(args) {
  const steps = args?.steps;
  assert(Array.isArray(steps) && steps.length >= 1 && steps.length <= QUOTE_MAX_STEPS, 'invalid_plan', `steps must list 1 to ${QUOTE_MAX_STEPS} calls`);
  return steps.map((step, i) => {
    assert(step && typeof step === 'object' && typeof step.tool === 'string' && step.tool.length <= 80, 'invalid_plan', `steps[${i}].tool must name a gateway tool`);
    const a = step.arguments ?? {};
    assert(a && typeof a === 'object' && !Array.isArray(a), 'invalid_plan', `steps[${i}].arguments must be an object`);
    return { tool: step.tool, arguments: a };
  });
}

/** The site's quote in a dry-run answer, or null when it is not one. */
export function dryRunQuote(result) {
  const data = result?.structuredContent;
  if (result?.isError || !data || data.dry_run !== true || !safe(data.price_microdollars)) return null;
  return { operation: typeof data.operation === 'string' ? data.operation.slice(0, 80) : null, price_microdollars: data.price_microdollars, ...(safe(data.balance_microdollars) ? { balance_microdollars: data.balance_microdollars } : {}) };
}

/**
 * What each step needs before any site is asked: its DBA fee, and for a site tool whether this
 * record may call it and whether the site can quote it. `toAsk` lists the steps to dry-run.
 */
export function planOutline(record, steps) {
  const granted = new Set(record.grants.flatMap(g => g.actions));
  const outline = steps.map((step, index) => {
    if (step.tool === 'explain_setup') return { index, tool: step.tool, status: 'quoted', dba_microdollars: price('read') };
    if (step.tool === 'joined_balances') return { index, tool: step.tool, status: 'quoted', dba_microdollars: price('read') + price('gateway_call') * balanceTools(record).length };
    const tool = GATEWAY_SITE_TOOLS.find(t => t.name === step.tool);
    if (!tool) return { index, tool: step.tool, status: 'unknown_tool', dba_microdollars: 0 };
    const base = { index, tool: step.tool, site: tool.site, dba_microdollars: price('gateway_call') };
    if (!record.aud.includes(tool.site)) return { ...base, status: 'not_allowed', reason: `this connection does not reach ${tool.site}` };
    const missing = tool.scopes.filter(s => !granted.has(s));
    if (missing.length) return { ...base, status: 'not_allowed', reason: `needs ${missing.join(', ')}`, missing };
    if (!tool.dry_run) return { ...base, status: 'unquoted', reason: `${tool.site} cannot quote ${tool.tool} without running it; its price is on the site's pricing page` };
    return { ...base, status: 'asking', siteTool: tool, args: step.arguments };
  });
  return { outline, toAsk: outline.filter(s => s.status === 'asking') };
}

/**
 * Ask the sites for the outlined dry runs (in parallel; the caller has already paid one
 * gateway_call per ask) and total the plan.
 */
export async function quotePlan(env, account, record, { outline, toAsk }, options) {
  const answers = await Promise.all(toAsk.map(s => callSiteTool(env, account, record, s.siteTool, s.args, { [DRY_RUN_META]: true }, options)));
  toAsk.forEach((s, i) => {
    const quote = dryRunQuote(answers[i]);
    delete s.siteTool; delete s.args;
    if (quote) Object.assign(s, { status: 'quoted', site_microdollars: quote.price_microdollars, ...(quote.operation ? { operation: quote.operation } : {}), ...(quote.balance_microdollars !== undefined ? { balance_microdollars: quote.balance_microdollars } : {}) });
    else Object.assign(s, { status: 'unquoted', reason: answers[i]?.isError ? `${s.site} refused the dry run` : `${s.site} did not answer with a quote` });
  });
  const sites = {};
  for (const s of outline.filter(x => x.site_microdollars !== undefined)) {
    const site = (sites[s.site] ??= { site: s.site, price_microdollars: 0 });
    site.price_microdollars += s.site_microdollars;
    if (s.balance_microdollars !== undefined) site.balance_microdollars = s.balance_microdollars;
  }
  const siteTotals = Object.values(sites).map(s => ({ ...s, ...(s.balance_microdollars !== undefined ? { sufficient: s.balance_microdollars >= s.price_microdollars } : {}) }));
  const dba = outline.reduce((sum, s) => sum + s.dba_microdollars, 0);
  const priced = siteTotals.reduce((sum, s) => sum + s.price_microdollars, 0);
  return {
    steps: outline.map(({ balance_microdollars: _b, ...s }) => s),
    dba_microdollars: dba, sites: siteTotals, total_microdollars: dba + priced,
    complete: outline.every(s => s.status === 'quoted'),
    note: 'A quote, not a reservation: prices and balances can change before the calls are made. DBA\'s fees come from your DBA balance, each site\'s price from your balance at that site.'
  };
}

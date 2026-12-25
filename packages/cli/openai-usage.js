/**
 * Local OpenAI organization usage & cost helper (`dba openai usage`, task B17 VX10, OA9 §12.2):
 * runs strictly on the user's machine with their own OPENAI_ADMIN_KEY (never sent to DBA) and
 * displays OpenAI's Costs and Completions Usage API totals beside DBA's OpenAI link spend.
 */
import { UsageError, ApiError } from './errors.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const PROJECT_RE = /^proj_[A-Za-z0-9_-]{1,128}$/;
const MAX_PAGES = 10;

/**
 * Resolve a UTC month (`YYYY-MM`, default current UTC month) to unix-second bounds for OpenAI's
 * `/v1/organization/costs` and `/v1/organization/usage/completions` APIs.
 */
export function monthBounds(month, now = new Date()) {
  let year; let m;
  if (month === undefined || month === null || month === '') {
    year = now.getUTCFullYear();
    m = now.getUTCMonth() + 1;
  } else {
    const match = MONTH_RE.exec(String(month).trim());
    if (!match) throw new UsageError('--month must be YYYY-MM (UTC), e.g. 2026-12');
    year = Number(match[1]);
    m = Number(match[2]);
  }
  const startMs = Date.UTC(year, m - 1, 1, 0, 0, 0);
  const nextMonthMs = Date.UTC(year, m, 1, 0, 0, 0);
  const nowSec = Math.floor(now.getTime() / 1000);
  const startTime = Math.floor(startMs / 1000);
  const endTime = Math.min(Math.floor(nextMonthMs / 1000), Math.max(startTime + 1, nowSec));
  return { month: `${year}-${String(m).padStart(2, '0')}`, startTime, endTime };
}

/** Validate the OpenAI API origin (HTTPS, or http:// on loopback for local testing). */
export function openaiOrigin(raw = 'https://api.openai.com') {
  let url;
  try { url = new URL(raw); } catch { throw new UsageError(`Invalid --openai-origin URL: ${raw}`); }
  const ok = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!ok || url.username || url.password) {
    throw new UsageError('--openai-origin must be https://… (or http:// on localhost/127.0.0.1) with no credentials');
  }
  return url.origin;
}

/** Validate an optional OpenAI project filter (`proj_…`). */
export function cleanProjectId(raw) {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const id = String(raw).trim();
  if (!PROJECT_RE.test(id)) throw new UsageError('--project must be an OpenAI project id (proj_…)');
  return id;
}

async function fetchPaginated(baseUrl, adminKey, fetcher) {
  const buckets = [];
  let page = null;
  let pages = 0;
  do {
    const url = new URL(baseUrl);
    if (page) url.searchParams.set('page', page);
    let response;
    try {
      response = await fetcher(url.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: { Authorization: `Bearer ${adminKey}`, Accept: 'application/json' }
      });
    } catch (error) {
      throw new ApiError(`Could not reach ${url.origin}: ${error.cause?.message || error.message}`, 'network_error');
    }
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* handled below */ }
    if (!response.ok) {
      throw new ApiError(json?.error?.message || `OpenAI answered HTTP ${response.status}`, json?.error?.code || 'openai_error', response.status, json);
    }
    if (!json || !Array.isArray(json.data)) throw new ApiError(`Unexpected response from ${url.pathname}`, 'invalid_response', response.status);
    buckets.push(...json.data);
    page = json.has_more && typeof json.next_page === 'string' && json.next_page ? json.next_page : null;
    pages++;
  } while (page && pages < MAX_PAGES);
  return { buckets, truncated: Boolean(page) };
}

/** The Costs API's daily buckets added up: { totalUsd, currency }. */
function costTotals(buckets) {
  let totalUsd = 0;
  let currency = 'usd';
  for (const { amount } of buckets.flatMap(bucket => bucket.results || []).filter(Boolean)) {
    const value = Number(amount?.value);
    if (Number.isFinite(value)) totalUsd += value;
    if (typeof amount?.currency === 'string' && amount.currency) currency = amount.currency.toLowerCase();
  }
  return { totalUsd, currency };
}

/** The Completions Usage API's daily buckets added up, under the names the report uses. */
function completionTotals(buckets) {
  const results = buckets.flatMap(bucket => bucket.results || []);
  const total = field => results.reduce((sum, r) => sum + (Number(r?.[field]) || 0), 0);
  return { input_tokens: total('input_tokens'), output_tokens: total('output_tokens'), cached_input_tokens: total('input_cached_tokens'), requests: total('num_model_requests') };
}

/**
 * Fetch OpenAI organization costs and completions usage directly from OpenAI using the caller's
 * local `OPENAI_ADMIN_KEY`. Nothing is sent to devicebasedauth.org.
 */
export async function fetchOpenaiUsage({ adminKey, month, projectId, origin = 'https://api.openai.com', now = new Date(), fetch = (...args) => globalThis.fetch(...args) }) {
  if (!adminKey || typeof adminKey !== 'string' || !adminKey.trim()) {
    throw new UsageError('Set OPENAI_ADMIN_KEY in your environment (never sent to devicebasedauth.org)');
  }
  const base = openaiOrigin(origin);
  const project = cleanProjectId(projectId);
  const bounds = monthBounds(month, now);
  const common = new URLSearchParams({ start_time: String(bounds.startTime), end_time: String(bounds.endTime), bucket_width: '1d', limit: '31' });
  if (project) common.append('project_ids', project);

  const [costsPage, compPage] = await Promise.all([
    fetchPaginated(`${base}/v1/organization/costs?${common}`, adminKey.trim(), fetch),
    fetchPaginated(`${base}/v1/organization/usage/completions?${common}`, adminKey.trim(), fetch)
  ]);

  const { totalUsd, currency } = costTotals(costsPage.buckets);
  return {
    month: bounds.month,
    start_time: bounds.startTime,
    end_time: bounds.endTime,
    project_id: project ?? null,
    costs: { total_usd: Number(totalUsd.toFixed(6)), currency, buckets: costsPage.buckets.length, truncated: costsPage.truncated },
    completions: { ...completionTotals(compPage.buckets), buckets: compPage.buckets.length, truncated: compPage.truncated }
  };
}

/**
 * Summarize DBA's OpenAI links (and any Foundry links serving OpenAI models) from `GET /api/v1/links`
 * for the requested UTC month (`YYYY-MM`).
 */
export function summarizeDbaOpenaiLinks(links, month) {
  const openaiLinks = (Array.isArray(links) ? links : []).filter(l => l.provider === 'openai');
  let totalFee = 0; let brokerFee = 0; let brokerCalls = 0; let tokenFee = 0; let tokenCalls = 0;
  const items = openaiLinks.map(l => {
    const s = l.spend_month && l.spend_month.month === month ? l.spend_month : null;
    const fee = s?.fee_microdollars ?? 0;
    const bFee = s?.broker_fee_microdollars ?? 0;
    const bCalls = s?.broker_calls ?? 0;
    const tFee = s?.link_token_microdollars ?? 0;
    const tCalls = s?.link_token_calls ?? 0;
    totalFee += fee; brokerFee += bFee; brokerCalls += bCalls; tokenFee += tFee; tokenCalls += tCalls;
    return {
      id: l.id, name: l.name, status: l.status,
      monthly_cap_microdollars: l.monthly_cap_microdollars ?? null,
      fee_microdollars: fee, broker_fee_microdollars: bFee, broker_calls: bCalls,
      link_token_microdollars: tFee, link_token_calls: tCalls
    };
  });
  return {
    month,
    link_count: items.length,
    fee_microdollars: totalFee,
    broker_fee_microdollars: brokerFee,
    broker_calls: brokerCalls,
    link_token_microdollars: tokenFee,
    link_token_calls: tokenCalls,
    links: items
  };
}

function fmtUsd(amount) { return `$${Number(amount).toFixed(4)}`; }
function fmtMicro(micro) { return `${micro} µ$ (${fmtUsd(micro / 1_000_000)})`; }

/** Format a side-by-side terminal report of OpenAI org usage and DBA link broker fees. */
export function formatOpenaiUsageReport({ month, openai, dba }) {
  const lines = [
    `OpenAI usage vs. devicebasedauth.org (${month} UTC${openai.project_id ? `, project ${openai.project_id}` : ''})`,
    '',
    'OpenAI organization (fetched locally with OPENAI_ADMIN_KEY):',
    `  Costs:        ${fmtUsd(openai.costs.total_usd)} ${openai.costs.currency.toUpperCase()} (${openai.costs.buckets} daily bucket${openai.costs.buckets === 1 ? '' : 's'}${openai.costs.truncated ? ', truncated' : ''})`,
    `  Completions:  ${openai.completions.requests.toLocaleString('en-US')} requests, ${openai.completions.input_tokens.toLocaleString('en-US')} input (${openai.completions.cached_input_tokens.toLocaleString('en-US')} cached), ${openai.completions.output_tokens.toLocaleString('en-US')} output tokens`
  ];
  lines.push('');
  if (!dba) {
    lines.push('devicebasedauth.org OpenAI links: (skipped or not configured; set DBA_API_KEY or enroll this device to compare)');
  } else {
    lines.push(`devicebasedauth.org OpenAI links (${dba.link_count}):`);
    lines.push(`  Broker fees:  ${fmtMicro(dba.broker_fee_microdollars)} (${dba.broker_calls} calls)`);
    lines.push(`  Token fees:   ${fmtMicro(dba.link_token_microdollars)} (${dba.link_token_calls} calls)`);
    lines.push(`  Total fees:   ${fmtMicro(dba.fee_microdollars)}`);
    for (const l of dba.links) {
      const cap = l.monthly_cap_microdollars ? `, cap ${fmtMicro(l.monthly_cap_microdollars)}` : '';
      lines.push(`  - ${l.id} (${l.name}, ${l.status}): ${fmtMicro(l.fee_microdollars)}${cap}`);
    }
  }
  lines.push('');
  lines.push('Note: OPENAI_ADMIN_KEY stayed on this machine and was never sent to devicebasedauth.org.');
  return lines;
}

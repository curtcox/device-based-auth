/**
 * Additional model-broker routes on the shared VX10 core:
 * - POST /api/v1/openai/realtime/client_secrets (OA7/OA11): ephemeral Realtime client secrets
 *   (TTL ≤ 120 s) with per-account OpenAI-Safety-Identifier through an OpenAI link.
 * - GET /api/v1/claude/usage (AN §11.2 / VX10 spend rows): organization usage & cost reports
 *   through an Anthropic link with the `usage` operation.
 */
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { BROKER_MAX_BODY, BROKER_MAX_TOKENS, FAMILIES, vendorError, vendorUserId } from '../services/broker.js';
import { extractRequestedTools, parseAllowedServerTools } from '../services/broker-tools.js';
import { recordLinkResult, requireModelGrant } from './broker.js';

const MODEL = /^[a-z0-9][a-z0-9.:@_-]{0,99}$/;
const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const PAGE = /^[A-Za-z0-9_=-]{1,512}$/;
const MAX_REALTIME_TTL_S = 120;
const REALTIME_SESSION_KEYS = new Set(['type', 'model', 'instructions', 'audio', 'output_modalities', 'max_output_tokens', 'tools', 'tool_choice']);
const USAGE_GROUP_BY = {
  messages: new Set(['api_key_id', 'workspace_id', 'service_tier', 'context_window', 'model', 'inference_geo']),
  cost: new Set(['workspace_id', 'description'])
};
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Validate a Realtime client-secret request: { link?, expires_after?: { anchor?, seconds }, session }.
 * Enforces TTL ≤ 120 s, safe session members only, and normalizes declared tools and output cap.
 */
export function cleanRealtimeRequest(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, expires_after: expiresAfter, session, ...rest } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');

  let expires = { anchor: 'created_at', seconds: 60 };
  if (expiresAfter !== undefined) {
    assert(isObject(expiresAfter) && Object.keys(expiresAfter).every(k => k === 'anchor' || k === 'seconds'), 'invalid_request', 'expires_after may contain only anchor and seconds');
    assert(expiresAfter.anchor === undefined || expiresAfter.anchor === 'created_at', 'invalid_request', 'expires_after.anchor must be "created_at"');
    assert(Number.isSafeInteger(expiresAfter.seconds) && expiresAfter.seconds >= 10 && expiresAfter.seconds <= MAX_REALTIME_TTL_S, 'invalid_ttl', `expires_after.seconds must be an integer from 10 to ${MAX_REALTIME_TTL_S}`);
    expires = { anchor: 'created_at', seconds: expiresAfter.seconds };
  }

  assert(isObject(session), 'invalid_request', 'session must be a JSON object');
  const unknownSession = Object.keys(session).filter(k => !REALTIME_SESSION_KEYS.has(k));
  assert(!unknownSession.length, 'invalid_request', `Unsupported session members: ${unknownSession.join(', ')}`);
  assert(session.type === 'realtime' || session.type === 'transcription', 'invalid_request', 'session.type must be "realtime" or "transcription"');
  assert(typeof session.model === 'string' && MODEL.test(session.model), 'invalid_model', 'session.model must name a realtime model');
  assert(session.instructions === undefined || (typeof session.instructions === 'string' && session.instructions.length <= 16_384), 'invalid_request', 'session.instructions must be at most 16,384 characters');
  assert(session.output_modalities === undefined || (Array.isArray(session.output_modalities) && session.output_modalities.length >= 1 && session.output_modalities.every(m => m === 'audio' || m === 'text')), 'invalid_request', 'session.output_modalities must list audio and/or text');
  assert(session.audio === undefined || isObject(session.audio), 'invalid_request', 'session.audio must be an object');

  let maxOutputTokens;
  if (session.max_output_tokens !== undefined) {
    if (session.max_output_tokens === 'inf') {
      // Unbounded response tokens exceed any finite grant max_output_tokens cap.
      maxOutputTokens = BROKER_MAX_TOKENS + 1;
    } else {
      assert(Number.isSafeInteger(session.max_output_tokens) && session.max_output_tokens >= 1 && session.max_output_tokens <= BROKER_MAX_TOKENS, 'invalid_max_tokens', `session.max_output_tokens must be 1–${BROKER_MAX_TOKENS} or "inf"`);
      maxOutputTokens = session.max_output_tokens;
    }
  }
  const tools = extractRequestedTools('openai', session);
  return { model: session.model, link, maxOutputTokens, tools, body: { expires_after: expires, session } };
}

/**
 * POST /api/v1/openai/realtime/client_secrets (STATUS B17 VX10, OA11): mint a short-lived
 * (≤ 120 s) OpenAI Realtime client secret through an OpenAI link with the `realtime` operation.
 */
export async function brokerRealtimeSecret(_route, request, env, auth) {
  let input;
  try { input = JSON.parse(await readText(request, BROKER_MAX_BODY)); } catch (error) { if (error.code) throw error; assert(false, 'invalid_json', 'The body is not valid JSON'); }
  const { model, link, maxOutputTokens, tools, body } = cleanRealtimeRequest(input);
  const allowedServerTools = parseAllowedServerTools(request);
  const cap = requireModelGrant(auth, 'openai-realtime', model, maxOutputTokens, link, tools, allowedServerTools);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: 'openai-realtime', link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES['openai-realtime'].routes[paid.provider];
  const safetyId = await vendorUserId(env.TOKEN_SIGNING_KEY, 'openai', auth.account);
  let response;
  try {
    response = await vendorFetch(env)(spec.url(paid), {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(60_000),
      headers: { ...spec.headers(paid.access_token, request, safetyId), 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  const text = await response.text();
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, text.slice(0, 8192));
    return new Response(JSON.stringify(error.body), { status: error.status, headers: dba });
  }
  return new Response(text, { status: response.status, headers: dba });
}

/**
 * Validate query parameters for GET /api/v1/claude/usage.
 * Supports Anthropic's messages usage report (`report=messages`, default) and cost report (`report=cost`).
 */
export function cleanUsageQuery(params) {
  const allowed = new Set(['report', 'starting_at', 'ending_at', 'bucket_width', 'group_by', 'limit', 'page', 'link']);
  for (const key of params.keys()) assert(allowed.has(key), 'invalid_request', `Unknown query parameter "${key}"`);
  const report = params.get('report') ?? 'messages';
  assert(report === 'messages' || report === 'cost', 'invalid_request', 'report must be "messages" or "cost"');
  const startingAt = params.get('starting_at');
  assert(startingAt && ISO_UTC.test(startingAt), 'invalid_request', 'starting_at is required (ISO-8601 UTC, e.g. 2026-12-01T00:00:00Z)');
  const endingAt = params.get('ending_at');
  assert(endingAt === null || ISO_UTC.test(endingAt), 'invalid_request', 'ending_at must be ISO-8601 UTC (YYYY-MM-DDTHH:MM:SSZ)');
  const bucketWidth = params.get('bucket_width');
  const validWidths = report === 'cost' ? ['1d'] : ['1m', '1h', '1d'];
  assert(bucketWidth === null || validWidths.includes(bucketWidth), 'invalid_request', `bucket_width must be one of ${validWidths.join(', ')}`);
  const limit = params.get('limit');
  assert(limit === null || (/^\d{1,2}$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 31), 'invalid_request', 'limit must be an integer from 1 to 31');
  const page = params.get('page');
  assert(page === null || PAGE.test(page), 'invalid_request', 'page must be a valid pagination token');
  const link = params.get('link') ?? undefined;
  assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
  const groupBy = params.getAll('group_by');
  assert(groupBy.length <= 6 && groupBy.every(g => USAGE_GROUP_BY[report].has(g)), 'invalid_request', `group_by values for ${report} must be from ${[...USAGE_GROUP_BY[report]].join(', ')}`);

  const out = new URLSearchParams({ starting_at: startingAt });
  if (endingAt) out.set('ending_at', endingAt);
  if (bucketWidth) out.set('bucket_width', bucketWidth);
  for (const g of groupBy) out.append('group_by[]', g);
  if (limit) out.set('limit', limit);
  if (page) out.set('page', page);
  return { link, endpoint: report === 'cost' ? 'cost_report' : 'usage_report/messages', params: out.toString() };
}

/**
 * GET /api/v1/claude/usage (STATUS B17 VX10 spend rows, AN §11.2): read organization usage or cost
 * from Anthropic through a live Anthropic link that allows the `usage` operation. Needs links:read.
 */
export async function brokerClaudeUsage(_route, request, env, auth) {
  const query = cleanUsageQuery(new URL(request.url).searchParams);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: 'claude-usage', link: query.link, price: price('broker_fee') });
  const spec = FAMILIES['claude-usage'].routes[paid.provider];
  let response;
  try {
    response = await vendorFetch(env)(spec.url(paid, query), {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(60_000),
      headers: spec.headers(paid.access_token, request)
    });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  const text = await response.text();
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, text.slice(0, 8192));
    return new Response(JSON.stringify(error.body), { status: error.status, headers: dba });
  }
  return new Response(text, { status: response.status, headers: dba });
}

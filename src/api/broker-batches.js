/**
 * Model-broker Batch API routes on the shared VX10 core (task B14 OA8 §11.4, B13 AN8):
 * - OpenAI Batches (through an OpenAI link with `batches`, or Azure OpenAI Foundry link):
 *   POST/GET /api/v1/openai/batches, GET /api/v1/openai/batches/:id, POST /api/v1/openai/batches/:id/cancel
 * - Anthropic Message Batches (through an Anthropic link with `batches`):
 *   POST/GET /api/v1/claude/batches, GET /api/v1/claude/batches/:id, POST /api/v1/claude/batches/:id/cancel
 *
 * No request prompts or batch outputs are logged or stored. Refusals before the vendor call cost nothing.
 */
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { BROKER_MAX_BODY, BROKER_MAX_TOKENS, FAMILIES, vendorError } from '../services/broker.js';
import { recordLinkResult, requireModelGrant } from './broker.js';
import { MINUTE } from '../utils/time.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const FILE_ID = /^file-[A-Za-z0-9_-]{4,120}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.:@_-]{0,99}$/;
const CUSTOM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const CURSOR_RE = /^[A-Za-z0-9_=-]{1,256}$/;
const BATCH_ID_RE = {
  'openai-batches': /^batch_[A-Za-z0-9_-]{4,120}$/,
  'claude-batches': /^msgbatch_[A-Za-z0-9_-]{4,120}$/
};
const OPENAI_ENDPOINTS = new Set(['/v1/responses', '/v1/chat/completions', '/v1/embeddings']);
const CLAUDE_FORBIDDEN = new Set(['mcp_servers', 'container', 'metadata']);
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/** Validate POST /api/v1/openai/batches body. */
export function cleanOpenaiBatchCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, input_file_id: inputFileId, endpoint, completion_window: windowVal = '24h', metadata, ...rest } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  assert(typeof inputFileId === 'string' && FILE_ID.test(inputFileId), 'invalid_request', 'input_file_id must be an OpenAI file id (file-…)');
  assert(typeof endpoint === 'string' && OPENAI_ENDPOINTS.has(endpoint), 'invalid_request', `endpoint must be one of ${[...OPENAI_ENDPOINTS].join(', ')}`);
  assert(windowVal === '24h', 'invalid_request', 'completion_window must be "24h"');
  let cleanMeta;
  if (metadata !== undefined) {
    assert(isObject(metadata), 'invalid_request', 'metadata must be a flat object of strings');
    const entries = Object.entries(metadata);
    assert(entries.length <= 16, 'invalid_request', 'metadata may have at most 16 entries');
    cleanMeta = {};
    for (const [k, v] of entries) {
      assert(k.length >= 1 && k.length <= 64 && typeof v === 'string' && v.length <= 512, 'invalid_request', 'metadata keys (1–64) and values (≤ 512) must be strings');
      cleanMeta[k] = v;
    }
  }
  return {
    link,
    resourceTarget: endpoint.replace(/^\/v1\//, ''),
    body: { input_file_id: inputFileId, endpoint, completion_window: windowVal, ...(cleanMeta ? { metadata: cleanMeta } : {}) }
  };
}

/** Validate POST /api/v1/claude/batches body. */
export function cleanClaudeBatchCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, requests, ...rest } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  assert(Array.isArray(requests) && requests.length >= 1 && requests.length <= 1000, 'invalid_request', 'requests must list 1–1000 batch items');
  const seen = new Set();
  const maxByModel = new Map();
  for (let i = 0; i < requests.length; i++) {
    const item = requests[i];
    assert(isObject(item) && typeof item.custom_id === 'string' && CUSTOM_ID_RE.test(item.custom_id), 'invalid_request', `requests[${i}].custom_id must be 1–64 safe characters`);
    assert(!seen.has(item.custom_id), 'invalid_request', `requests[${i}].custom_id (${item.custom_id}) is duplicated`);
    seen.add(item.custom_id);
    assert(isObject(item.params), 'invalid_request', `requests[${i}].params must be a JSON object`);
    const p = item.params;
    for (const key of Object.keys(p)) {
      assert(!CLAUDE_FORBIDDEN.has(key), 'invalid_request', `requests[${i}].params.${key} is not allowed through the broker`);
    }
    assert(typeof p.model === 'string' && MODEL_RE.test(p.model), 'invalid_model', `requests[${i}].params.model must name a model`);
    assert(Number.isSafeInteger(p.max_tokens) && p.max_tokens >= 1 && p.max_tokens <= BROKER_MAX_TOKENS, 'invalid_max_tokens', `requests[${i}].params.max_tokens must be 1–${BROKER_MAX_TOKENS}`);
    assert(Array.isArray(p.messages) && p.messages.length >= 1, 'invalid_request', `requests[${i}].params.messages must be a non-empty array`);
    maxByModel.set(p.model, Math.max(maxByModel.get(p.model) ?? 0, p.max_tokens));
  }
  return { link, maxByModel, body: { requests } };
}

function cleanListQuery(family, params) {
  const allowed = family === 'openai-batches' ? new Set(['limit', 'after', 'link']) : new Set(['limit', 'after_id', 'before_id', 'link']);
  for (const key of params.keys()) assert(allowed.has(key), 'invalid_request', `Unknown query parameter "${key}"`);
  const link = params.get('link') ?? undefined;
  assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
  const out = new URLSearchParams();
  const limit = params.get('limit');
  if (limit !== null) {
    assert(/^\d{1,3}$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 100, 'invalid_request', 'limit must be 1–100');
    out.set('limit', limit);
  }
  for (const key of ['after', 'after_id', 'before_id']) {
    const val = params.get(key);
    if (val !== null) {
      assert(CURSOR_RE.test(val), 'invalid_request', `${key} has an invalid format`);
      out.set(key, val);
    }
  }
  return { link, qs: out.toString() };
}

/** Merge multiple credential caps (from multi-model Claude batches) by taking the strictest limit. */
function mergeCaps(caps) {
  const valid = caps.filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const withLimits = valid.filter(c => typeof c.limit_microdollars === 'number');
  if (!withLimits.length) return valid[0];
  return { cid: valid[0].cid, limit_microdollars: Math.min(...withLimits.map(c => c.limit_microdollars)) };
}

/**
 * Shared handler for OpenAI Batches and Anthropic Message Batches (VX10, OA8 §11.4, AN8).
 */
export async function brokerBatches(route, request, env, auth) {
  const family = route.family;
  const search = new URL(request.url).searchParams;
  const isCancel = request.method === 'POST' && new URL(request.url).pathname.endsWith('/cancel');

  let link;
  let cap = null;
  let method = request.method;
  let vendorPath = '';
  let bodyText;

  if (request.method === 'POST' && !isCancel) {
    let input;
    try { input = JSON.parse(await readText(request, BROKER_MAX_BODY)); }
    catch (error) { if (error.code) throw error; assert(false, 'invalid_json', 'The body is not valid JSON'); }
    if (family === 'openai-batches') {
      const cleaned = cleanOpenaiBatchCreate(input);
      link = cleaned.link;
      cap = requireModelGrant(auth, family, cleaned.resourceTarget, undefined, link);
      bodyText = JSON.stringify(cleaned.body);
    } else {
      const cleaned = cleanClaudeBatchCreate(input);
      link = cleaned.link;
      const caps = [];
      for (const [model, maxTokens] of cleaned.maxByModel) {
        caps.push(requireModelGrant(auth, family, model, maxTokens, link));
      }
      cap = mergeCaps(caps);
      bodyText = JSON.stringify(cleaned.body);
    }
  } else if (route.params.id) {
    const id = route.params.id;
    assert(BATCH_ID_RE[family].test(id), 'not_found', 'Batch not found', 404);
    link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    cap = requireModelGrant(auth, family, '*', undefined, link);
    vendorPath = isCancel ? `/${encodeURIComponent(id)}/cancel` : `/${encodeURIComponent(id)}`;
  } else {
    const q = cleanListQuery(family, search);
    link = q.link;
    cap = requireModelGrant(auth, family, '*', undefined, link);
    vendorPath = q.qs ? `?${q.qs}` : '';
  }

  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[family].routes[paid.provider];
  const url = `${spec.url(paid)}${vendorPath}`;
  let response;
  try {
    response = await vendorFetch(env)(url, {
      method, redirect: 'manual', signal: AbortSignal.timeout(MINUTE),
      headers: { ...spec.headers(paid.access_token, request), ...(bodyText !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(bodyText !== undefined ? { body: bodyText } : {})
    });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = {
    'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars),
    'Cache-Control': 'no-store', 'Content-Type': 'application/json'
  };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  const text = await response.text();
  if (!response.ok) {
    const err = vendorError(paid.provider, response.status, text.slice(0, 8192));
    return new Response(JSON.stringify(err.body), { status: err.status, headers: dba });
  }
  return new Response(text, { status: response.status, headers: dba });
}

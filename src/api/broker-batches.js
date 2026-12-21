/**
 * Model-broker Batch API routes on the shared VX10 core (task B14 OA8 §11.4, B13 AN8):
 * - OpenAI Batches (through an OpenAI link with `batches`, or Azure OpenAI Foundry link):
 *   POST/GET /api/v1/openai/batches, GET /api/v1/openai/batches/:id, POST /api/v1/openai/batches/:id/cancel
 * - Anthropic Message Batches (through an Anthropic link with `batches`):
 *   POST/GET /api/v1/claude/batches, GET /api/v1/claude/batches/:id, POST /api/v1/claude/batches/:id/cancel
 *
 * No request prompts or batch outputs are logged or stored. Refusals before the vendor call cost nothing.
 */
import { assert, isObject } from '../utils/errors.js';
import { BROKER_MAX_TOKENS } from '../services/broker.js';
import { checkLink, linkParam, listQuery, noOtherMembers, readBrokerJson } from '../services/broker-input.js';
import { requireModelGrant } from './broker.js';
import { jsonInit, linkAnswer, linkExchange, payThroughLink } from './broker-link.js';

const FILE_ID = /^file-[A-Za-z0-9_-]{4,120}$/;
const MODEL_RE = /^[a-z0-9][a-z0-9.:@_-]{0,99}$/;
const CUSTOM_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const BATCH_ID_RE = {
  'openai-batches': /^batch_[A-Za-z0-9_-]{4,120}$/,
  'claude-batches': /^msgbatch_[A-Za-z0-9_-]{4,120}$/
};
const OPENAI_ENDPOINTS = new Set(['/v1/responses', '/v1/chat/completions', '/v1/embeddings']);
const CLAUDE_FORBIDDEN = new Set(['mcp_servers', 'container', 'metadata']);

/** Validate POST /api/v1/openai/batches body. */
function cleanOpenaiBatchCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, input_file_id: inputFileId, endpoint, completion_window: windowVal = '24h', metadata, ...rest } = input;
  noOtherMembers(rest);
  checkLink(link);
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
function cleanClaudeBatchCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, requests, ...rest } = input;
  noOtherMembers(rest);
  checkLink(link);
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

/** Merge multiple credential caps (from multi-model Claude batches) by taking the strictest limit. */
function mergeCaps(caps) {
  const valid = caps.filter(Boolean);
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];
  const withLimits = valid.filter(c => typeof c.limit_microdollars === 'number');
  if (!withLimits.length) return valid[0];
  return { cid: valid[0].cid, limit_microdollars: Math.min(...withLimits.map(c => c.limit_microdollars)) };
}

const LIST_PARAMS = { 'openai-batches': ['limit', 'after'], 'claude-batches': ['limit', 'after_id', 'before_id'] };

/** Check a new batch and its grant: { link, cap, body }. */
function planCreate(family, input, auth) {
  if (family === 'openai-batches') {
    const { link, resourceTarget, body } = cleanOpenaiBatchCreate(input);
    return { link, body, cap: requireModelGrant(auth, family, resourceTarget, { link }) };
  }
  const { link, maxByModel, body } = cleanClaudeBatchCreate(input);
  const caps = [...maxByModel].map(([model, maxTokens]) => requireModelGrant(auth, family, model, { maxOutputTokens: maxTokens, link }));
  return { link, body, cap: mergeCaps(caps) };
}

/** What to ask the vendor for, checked against the credential's grants before anything is charged. */
async function planBatchCall(route, request, auth) {
  const { family, params: { id } } = route;
  const search = new URL(request.url).searchParams;
  if (id) {
    assert(BATCH_ID_RE[family].test(id), 'not_found', 'Batch not found', 404);
    const link = linkParam(search);
    return { link, path: `/${encodeURIComponent(id)}${request.method === 'POST' ? '/cancel' : ''}`, cap: requireModelGrant(auth, family, '*', { link }) };
  }
  if (request.method === 'POST') return { path: '', ...planCreate(family, await readBrokerJson(request), auth) };
  const { link, query } = listQuery(search, LIST_PARAMS[family]);
  return { link, path: query, cap: requireModelGrant(auth, family, '*', { link }) };
}

/**
 * Shared handler for OpenAI Batches and Anthropic Message Batches (VX10, OA8 §11.4, AN8).
 */
export async function brokerBatches(route, request, env, auth) {
  const { link, cap, path, body } = await planBatchCall(route, request, auth);
  const { paid, spec } = await payThroughLink(env, auth, { family: route.family, link, cap });
  const headers = spec.headers(paid.access_token, request);
  const init = body ? jsonInit(request.method, headers, body) : { method: request.method, headers };
  return linkAnswer(await linkExchange(env, auth, paid, `${spec.url(paid)}${path}`, init));
}

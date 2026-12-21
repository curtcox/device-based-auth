/**
 * Model-broker Vector Stores & Files API routes on the shared VX10 core:
 * - OpenAI Vector Stores (task B14 OA8 §11.4, through an OpenAI `vector_stores` or Azure Foundry link):
 *   GET/POST /api/v1/openai/vector_stores, GET/DELETE /api/v1/openai/vector_stores/:id,
 *   GET/POST /api/v1/openai/vector_stores/:id/files, DELETE /api/v1/openai/vector_stores/:id/files/:file_id
 *   Always discloses non-ZDR eligibility (`DBA-ZDR-Eligible: false`) and requires `acknowledge_non_zdr: true` on writes.
 * - Anthropic Files API (task B13 AN11 §12.3, through an Anthropic `files` link):
 *   GET /api/v1/claude/files, GET/DELETE /api/v1/claude/files/:id, GET /api/v1/claude/files/:id/content
 *   Streams generated documents (≤ 10 MiB) with `DBA-Content-SHA256` for publishing to HashBin with `claude.file` provenance.
 */
import { assert, isObject } from '../utils/errors.js';
import { checkLink, linkParam, listQuery, noOtherMembers, readBrokerJson } from '../services/broker-input.js';
import { requireModelGrant } from './broker.js';
import { jsonInit, linkAnswer, linkExchange, linkRefusal, payThroughLink } from './broker-link.js';

const VS_ID = /^vs_[A-Za-z0-9_-]{4,120}$/;
const OPENAI_FILE_ID = /^file-[A-Za-z0-9_-]{4,120}$/;
const CLAUDE_FILE_ID = /^file_[A-Za-z0-9_-]{4,120}$/;
const FILENAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_CLAUDE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_SYNC_BYTES = 512 * 1024;

function cleanFlatMap(obj, name, maxEntries = 16) {
  assert(isObject(obj), 'invalid_request', `${name} must be a JSON object`);
  const entries = Object.entries(obj);
  assert(entries.length <= maxEntries, 'invalid_request', `${name} may have at most ${maxEntries} entries`);
  const out = {};
  for (const [k, v] of entries) {
    assert(k.length >= 1 && k.length <= 64, 'invalid_request', `${name} keys must be 1–64 characters`);
    assert(
      (typeof v === 'string' && v.length <= 512) || (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean',
      'invalid_request',
      `${name}.${k} must be a string (≤ 512), finite number, or boolean`
    );
    out[k] = v;
  }
  return out;
}

function requireNonZdrAck(ack) {
  assert(ack === true, 'non_zdr_not_acknowledged', 'OpenAI vector stores retain indexed content and are not Zero Data Retention (ZDR) eligible; pass acknowledge_non_zdr: true to confirm');
}

/** Validate POST /api/v1/openai/vector_stores body. */
function cleanVectorStoreCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, name, file_ids: fileIds, expires_after: expiresAfter, metadata, acknowledge_non_zdr: ack, ...rest } = input;
  noOtherMembers(rest);
  requireNonZdrAck(ack);
  checkLink(link);
  assert(name === undefined || (typeof name === 'string' && name.trim().length > 0 && name.length <= 256), 'invalid_request', 'name must be 1–256 characters');
  if (fileIds !== undefined) {
    assert(Array.isArray(fileIds) && fileIds.length <= 100 && fileIds.every(f => typeof f === 'string' && OPENAI_FILE_ID.test(f)), 'invalid_request', 'file_ids must list up to 100 OpenAI file ids (file-…)');
  }
  if (expiresAfter !== undefined) {
    assert(isObject(expiresAfter) && expiresAfter.anchor === 'last_active_at' && Number.isSafeInteger(expiresAfter.days) && expiresAfter.days >= 1 && expiresAfter.days <= 365, 'invalid_request', 'expires_after must be { anchor: "last_active_at", days: 1..365 }');
  }
  const body = {
    ...(name !== undefined ? { name: name.trim() } : {}),
    ...(fileIds !== undefined ? { file_ids: fileIds } : {}),
    ...(expiresAfter !== undefined ? { expires_after: { anchor: 'last_active_at', days: expiresAfter.days } } : {}),
    ...(metadata !== undefined ? { metadata: cleanFlatMap(metadata, 'metadata') } : {})
  };
  return { link, body };
}

/** Validate POST /api/v1/openai/vector_stores/:id/files body (either existing `file_id` or inline content sync). */
function cleanVectorStoreFileAttach(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const {
    link, file_id: fileId, filename, content, content_type: contentType = 'text/markdown',
    attributes, chunking_strategy: chunking, acknowledge_non_zdr: ack, ...rest
  } = input;
  noOtherMembers(rest);
  requireNonZdrAck(ack);
  checkLink(link);

  const hasFileId = fileId !== undefined;
  const hasInline = content !== undefined;
  assert(hasFileId !== hasInline, 'invalid_request', 'Provide either file_id (existing OpenAI file) or content + filename to upload and sync');

  let upload = null;
  if (hasFileId) {
    assert(typeof fileId === 'string' && OPENAI_FILE_ID.test(fileId), 'invalid_request', 'file_id must be an OpenAI file id (file-…)');
  } else {
    assert(typeof filename === 'string' && FILENAME_RE.test(filename), 'invalid_request', 'filename must be 1–128 safe characters (letters, digits, ., _, -)');
    assert(typeof content === 'string' && content.length > 0 && new TextEncoder().encode(content).byteLength <= MAX_INLINE_SYNC_BYTES, 'invalid_request', `content must be a non-empty string ≤ ${MAX_INLINE_SYNC_BYTES} bytes`);
    assert(typeof contentType === 'string' && /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(contentType), 'invalid_request', 'content_type must be a valid MIME type');
    upload = { filename, content, contentType };
  }
  const cleanAttrs = attributes !== undefined ? cleanFlatMap(attributes, 'attributes') : undefined;
  if (chunking !== undefined) {
    assert(isObject(chunking) && (chunking.type === 'auto' || chunking.type === 'static'), 'invalid_request', 'chunking_strategy.type must be "auto" or "static"');
  }
  return { link, fileId: hasFileId ? fileId : null, upload, attributes: cleanAttrs, chunking };
}

async function readBoundedBytes(response, maxBytes) {
  const lenHeader = response.headers.get('Content-Length');
  if (lenHeader && Number(lenHeader) > maxBytes) {
    assert(false, 'payload_too_large', `File exceeds the ${maxBytes}-byte broker limit`, 413);
  }
  if (!response.body) return new Uint8Array(0);
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      assert(false, 'payload_too_large', `File exceeds the ${maxBytes}-byte broker limit`, 413);
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) { out.set(c, offset); offset += c.byteLength; }
  return out;
}

const toHex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');

const NON_ZDR = { 'DBA-ZDR-Eligible': 'false' };
const VECTOR_STORES = 'openai-vector-stores';
const STORE_LIST = ['limit', 'after', 'before', 'order'];

/**
 * What to ask the vendor for, checked against the credential's grants before anything is charged:
 * { link, cap, path } with the `body` of a new store, or the file to `attach`.
 */
async function planVectorStoreCall(route, request, auth) {
  const { id, file_id: fileId } = route.params;
  if (id) assert(VS_ID.test(id), 'not_found', 'Vector store not found', 404);
  if (fileId) assert(OPENAI_FILE_ID.test(fileId), 'not_found', 'Vector store file not found', 404);
  const search = new URL(request.url).searchParams;
  const files = route.path.endsWith('/files');
  const plan = (link, path, more = {}) => ({ link, path, ...more, cap: requireModelGrant(auth, VECTOR_STORES, id ?? (more.body ? 'new' : '*'), undefined, link) });
  const store = id ? `/${encodeURIComponent(id)}` : '';

  if (request.method === 'POST') {
    const input = await readBrokerJson(request);
    if (files) {
      const attach = cleanVectorStoreFileAttach(input);
      return plan(attach.link, `${store}/files`, { attach });
    }
    const { link, body } = cleanVectorStoreCreate(input);
    return plan(link, '', { body });
  }
  if (files || !id) {
    const { link, query } = listQuery(search, files ? [...STORE_LIST, 'filter'] : STORE_LIST);
    return plan(link, `${store}${files ? '/files' : ''}${query}`);
  }
  return plan(linkParam(search), fileId ? `${store}/files/${encodeURIComponent(fileId)}` : store);
}

/** Upload inline content as an OpenAI file: { exchange, fileId }, without a fileId when refused. */
async function uploadFile(env, auth, paid, url, headers, { content, contentType, filename }) {
  const form = new FormData();
  form.append('purpose', 'assistants');
  form.append('file', new Blob([content], { type: contentType }), filename);
  const exchange = await linkExchange(env, auth, paid, url, { method: 'POST', headers, body: form });
  if (!exchange.response.ok) return { exchange };
  const uploaded = await exchange.response.json().catch(() => null);
  assert(typeof uploaded?.id === 'string' && OPENAI_FILE_ID.test(uploaded.id), 'openai_upstream_error', 'OpenAI file upload did not return a file id', 502);
  return { exchange, fileId: uploaded.id };
}

/**
 * Handler for OpenAI Vector Stores (VX10, B14 OA8 §11.4): list, create, get, delete vector stores
 * and list, sync/attach, detach files through an OpenAI (`vector_stores`) or Azure Foundry link.
 */
export async function openaiVectorStores(route, request, env, auth) {
  const { link, cap, path, body: newStore, attach } = await planVectorStoreCall(route, request, auth);
  const charged = await payThroughLink(env, auth, { family: VECTOR_STORES, link, cap });
  const { spec } = charged;
  let { paid } = charged;
  const headers = spec.headers(paid.access_token, request);

  let body = newStore;
  if (attach) {
    let { fileId } = attach;
    if (attach.upload) {
      const uploaded = await uploadFile(env, auth, paid, spec.filesUrl(paid), headers, attach.upload);
      if (!uploaded.fileId) return linkRefusal({ ...uploaded.exchange, headers: { ...uploaded.exchange.headers, ...NON_ZDR } });
      ({ exchange: { paid }, fileId } = uploaded);
    }
    body = {
      file_id: fileId,
      ...(attach.attributes ? { attributes: attach.attributes } : {}),
      ...(attach.chunking ? { chunking_strategy: attach.chunking } : {})
    };
  }
  const init = body ? jsonInit(request.method, headers, body) : { method: request.method, headers };
  return linkAnswer(await linkExchange(env, auth, paid, `${spec.url(paid)}${path}`, init), NON_ZDR);
}

function planClaudeFileCall(route, request, auth) {
  const { id } = route.params;
  const search = new URL(request.url).searchParams;
  if (id) assert(CLAUDE_FILE_ID.test(id), 'not_found', 'Claude file not found', 404);
  const { link, query } = id ? { link: linkParam(search), query: '' } : listQuery(search, ['limit', 'after_id', 'before_id']);
  const path = id ? `/${encodeURIComponent(id)}${route.path.endsWith('/content') ? '/content' : ''}` : query;
  return { link, path, cap: requireModelGrant(auth, 'claude-files', id ?? '*', undefined, link) };
}

/**
 * Handler for Anthropic Files API (VX10, B13 AN11 §12.3): list, metadata, binary content download
 * (with `DBA-Content-SHA256` for HashBin `claude.file` provenance), and delete through an Anthropic `files` link.
 */
export async function claudeFiles(route, request, env, auth) {
  const { link, cap, path } = planClaudeFileCall(route, request, auth);
  const { paid, spec } = await payThroughLink(env, auth, { family: 'claude-files', link, cap });
  const exchange = await linkExchange(env, auth, paid, `${spec.url(paid)}${path}`, { method: request.method, headers: spec.headers(paid.access_token, request) });
  const { response, headers } = exchange;
  if (!response.ok || !route.path.endsWith('/content')) return linkAnswer(exchange);
  const bytes = await readBoundedBytes(response, MAX_CLAUDE_FILE_BYTES);
  return new Response(bytes, {
    status: response.status,
    headers: {
      ...headers,
      'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'X-Content-Type-Options': 'nosniff',
      'DBA-Content-SHA256': toHex(await crypto.subtle.digest('SHA-256', bytes))
    }
  });
}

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
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { BROKER_MAX_BODY, FAMILIES, vendorError } from '../services/broker.js';
import { recordLinkResult, requireModelGrant } from './broker.js';
import { MINUTE } from '../utils/time.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const VS_ID = /^vs_[A-Za-z0-9_-]{4,120}$/;
const OPENAI_FILE_ID = /^file-[A-Za-z0-9_-]{4,120}$/;
const CLAUDE_FILE_ID = /^file_[A-Za-z0-9_-]{4,120}$/;
const CURSOR_RE = /^[A-Za-z0-9_=-]{1,256}$/;
const FILENAME_RE = /^[A-Za-z0-9._-]{1,128}$/;
const MAX_CLAUDE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_INLINE_SYNC_BYTES = 512 * 1024;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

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

function cleanListQuery(params, allowedKeys) {
  for (const key of params.keys()) assert(allowedKeys.has(key), 'invalid_request', `Unknown query parameter "${key}"`);
  const link = params.get('link') ?? undefined;
  assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
  const out = new URLSearchParams();
  const limit = params.get('limit');
  if (limit !== null) {
    assert(/^\d{1,3}$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 100, 'invalid_request', 'limit must be 1–100');
    out.set('limit', limit);
  }
  for (const key of ['after', 'before', 'after_id', 'before_id', 'order', 'filter']) {
    const val = params.get(key);
    if (val === null) continue;
    if (key === 'order') assert(val === 'asc' || val === 'desc', 'invalid_request', 'order must be asc or desc');
    else if (key === 'filter') assert(['in_progress', 'completed', 'failed', 'cancelled'].includes(val), 'invalid_request', 'Invalid filter value');
    else assert(CURSOR_RE.test(val), 'invalid_request', `${key} has an invalid format`);
    out.set(key, val);
  }
  return { link, qs: out.toString() };
}

/** Validate POST /api/v1/openai/vector_stores body. */
export function cleanVectorStoreCreate(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, name, file_ids: fileIds, expires_after: expiresAfter, metadata, acknowledge_non_zdr: ack, ...rest } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(ack === true, 'non_zdr_not_acknowledged', 'OpenAI vector stores retain indexed content and are not Zero Data Retention (ZDR) eligible; pass acknowledge_non_zdr: true to confirm');
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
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
export function cleanVectorStoreFileAttach(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const {
    link, file_id: fileId, filename, content, content_type: contentType = 'text/markdown',
    attributes, chunking_strategy: chunking, acknowledge_non_zdr: ack, ...rest
  } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(ack === true, 'non_zdr_not_acknowledged', 'OpenAI vector stores retain indexed content and are not Zero Data Retention (ZDR) eligible; pass acknowledge_non_zdr: true to confirm');
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');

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

/**
 * Handler for OpenAI Vector Stores (VX10, B14 OA8 §11.4): list, create, get, delete vector stores
 * and list, sync/attach, detach files through an OpenAI (`vector_stores`) or Azure Foundry link.
 */
export async function openaiVectorStores(route, request, env, auth) {
  const family = 'openai-vector-stores';
  const search = new URL(request.url).searchParams;
  const vsId = route.params.id;
  const fileIdParam = route.params.file_id;
  const isFilesPath = route.path.endsWith('/files') || Boolean(fileIdParam);

  let link;
  let cap = null;
  let vendorPath = '';
  let bodyText;
  let attachPlan = null;

  if (vsId) assert(VS_ID.test(vsId), 'not_found', 'Vector store not found', 404);
  if (fileIdParam) assert(OPENAI_FILE_ID.test(fileIdParam), 'not_found', 'Vector store file not found', 404);

  if (request.method === 'POST' && !vsId) {
    let input;
    try { input = JSON.parse(await readText(request, BROKER_MAX_BODY)); }
    catch (error) { if (error.code) throw error; assert(false, 'invalid_json', 'The body is not valid JSON'); }
    const cleaned = cleanVectorStoreCreate(input);
    link = cleaned.link;
    cap = requireModelGrant(auth, family, 'new', undefined, link);
    bodyText = JSON.stringify(cleaned.body);
  } else if (request.method === 'POST' && vsId && isFilesPath) {
    let input;
    try { input = JSON.parse(await readText(request, BROKER_MAX_BODY)); }
    catch (error) { if (error.code) throw error; assert(false, 'invalid_json', 'The body is not valid JSON'); }
    attachPlan = cleanVectorStoreFileAttach(input);
    link = attachPlan.link;
    cap = requireModelGrant(auth, family, vsId, undefined, link);
    vendorPath = `/${encodeURIComponent(vsId)}/files`;
  } else if (vsId && fileIdParam && request.method === 'DELETE') {
    link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    cap = requireModelGrant(auth, family, vsId, undefined, link);
    vendorPath = `/${encodeURIComponent(vsId)}/files/${encodeURIComponent(fileIdParam)}`;
  } else if (vsId && isFilesPath && request.method === 'GET') {
    const q = cleanListQuery(search, new Set(['limit', 'after', 'before', 'order', 'filter', 'link']));
    link = q.link;
    cap = requireModelGrant(auth, family, vsId, undefined, link);
    vendorPath = `/${encodeURIComponent(vsId)}/files${q.qs ? `?${q.qs}` : ''}`;
  } else if (vsId) {
    link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    cap = requireModelGrant(auth, family, vsId, undefined, link);
    vendorPath = `/${encodeURIComponent(vsId)}`;
  } else {
    const q = cleanListQuery(search, new Set(['limit', 'after', 'before', 'order', 'link']));
    link = q.link;
    cap = requireModelGrant(auth, family, '*', undefined, link);
    vendorPath = q.qs ? `?${q.qs}` : '';
  }

  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[family].routes[paid.provider];
  const baseHeaders = spec.headers(paid.access_token, request);

  let response;
  try {
    if (attachPlan) {
      let targetFileId = attachPlan.fileId;
      if (attachPlan.upload) {
        const form = new FormData();
        form.append('purpose', 'assistants');
        form.append('file', new Blob([attachPlan.upload.content], { type: attachPlan.upload.contentType }), attachPlan.upload.filename);
        const uploadRes = await vendorFetch(env)(spec.filesUrl(paid), {
          method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(MINUTE),
          headers: baseHeaders, body: form
        });
        const uploadText = await uploadRes.text();
        if (!uploadRes.ok) {
          paid = await recordLinkResult(env, auth, paid, uploadRes);
          const err = vendorError(paid.provider, uploadRes.status, uploadText.slice(0, 8192));
          return new Response(JSON.stringify(err.body), {
            status: err.status,
            headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'DBA-ZDR-Eligible': 'false' }
          });
        }
        const uploaded = JSON.parse(uploadText);
        assert(typeof uploaded?.id === 'string' && OPENAI_FILE_ID.test(uploaded.id), 'openai_upstream_error', 'OpenAI file upload did not return a file id', 502);
        targetFileId = uploaded.id;
      }
      bodyText = JSON.stringify({
        file_id: targetFileId,
        ...(attachPlan.attributes ? { attributes: attachPlan.attributes } : {}),
        ...(attachPlan.chunking ? { chunking_strategy: attachPlan.chunking } : {})
      });
    }
    response = await vendorFetch(env)(`${spec.url(paid)}${vendorPath}`, {
      method: request.method, redirect: 'manual', signal: AbortSignal.timeout(MINUTE),
      headers: { ...baseHeaders, ...(bodyText !== undefined ? { 'Content-Type': 'application/json' } : {}) },
      ...(bodyText !== undefined ? { body: bodyText } : {})
    });
  } catch (err) {
    if (err.code) throw err;
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }

  paid = await recordLinkResult(env, auth, paid, response);
  const dba = {
    'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars),
    'DBA-ZDR-Eligible': 'false', 'Cache-Control': 'no-store', 'Content-Type': 'application/json'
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

/**
 * Handler for Anthropic Files API (VX10, B13 AN11 §12.3): list, metadata, binary content download
 * (with `DBA-Content-SHA256` for HashBin `claude.file` provenance), and delete through an Anthropic `files` link.
 */
export async function claudeFiles(route, request, env, auth) {
  const family = 'claude-files';
  const search = new URL(request.url).searchParams;
  const fileId = route.params.id;
  const isContent = route.path.endsWith('/content');

  let link;
  let cap = null;
  let vendorPath = '';

  if (fileId) {
    assert(CLAUDE_FILE_ID.test(fileId), 'not_found', 'Claude file not found', 404);
    link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    cap = requireModelGrant(auth, family, fileId, undefined, link);
    vendorPath = isContent ? `/${encodeURIComponent(fileId)}/content` : `/${encodeURIComponent(fileId)}`;
  } else {
    const q = cleanListQuery(search, new Set(['limit', 'after_id', 'before_id', 'link']));
    link = q.link;
    cap = requireModelGrant(auth, family, '*', undefined, link);
    vendorPath = q.qs ? `?${q.qs}` : '';
  }

  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[family].routes[paid.provider];
  let response;
  try {
    response = await vendorFetch(env)(`${spec.url(paid)}${vendorPath}`, {
      method: request.method, redirect: 'manual', signal: AbortSignal.timeout(MINUTE),
      headers: spec.headers(paid.access_token, request)
    });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = {
    'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars),
    'Cache-Control': 'no-store'
  };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');

  if (!response.ok) {
    const err = vendorError(paid.provider, response.status, (await response.text()).slice(0, 8192));
    return new Response(JSON.stringify(err.body), { status: err.status, headers: { ...dba, 'Content-Type': 'application/json' } });
  }

  if (isContent) {
    const bytes = await readBoundedBytes(response, MAX_CLAUDE_FILE_BYTES);
    const sha256 = toHex(await crypto.subtle.digest('SHA-256', bytes));
    return new Response(bytes, {
      status: response.status,
      headers: {
        ...dba,
        'Content-Type': response.headers.get('Content-Type') || 'application/octet-stream',
        'Content-Disposition': 'attachment',
        'X-Content-Type-Options': 'nosniff',
        'DBA-Content-SHA256': sha256
      }
    });
  }

  return new Response(await response.text(), { status: response.status, headers: { ...dba, 'Content-Type': 'application/json' } });
}

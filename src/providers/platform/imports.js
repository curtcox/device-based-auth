/**
 * Imports with proxy-asserted provenance (task B17 VX12; B12 GH5, B15 MS13, B16 GO12;
 * spec/provenance.md §3–4). `POST /api/v1/<vendor>/import` reads one fixed version of one file with
 * the caller's grant, through the same steps as the proxy (`matchRequest`, the grant check, the
 * narrowed vendor token), hashes the bytes and answers them with a provenance statement whose
 * source is `asserted_by: "proxy"` in the `DBA-Provenance` header. A site such as hashbin stores
 * the bytes and keeps the statement; the statement proves the hash came from that version.
 *
 * Sources (always a fixed version, never a moving path):
 * - GitHub `github.commit`: a repository file at a commit (`sha`, or `ref` resolved to one first);
 *   `github.release`: one asset of a release, with its tag's commit; `github.gist`: one file of a
 *   Gist at a revision (user token).
 * - Microsoft `microsoft.onedrive|sharepoint|word|excel|powerpoint`: a drive item at its `eTag`; or
 *   one worksheet of an Excel workbook as CSV (`format: "csv"`, `worksheet`), through Graph's workbook API.
 * - Google `google.drive` (a stored file at its head revision) and `google.docs|sheets|slides`
 *   (exported in a chosen format, at the file's version number); `google.photos`: one item the user
 *   picked in a Photos Picker session, downloaded in its original form (items do not change).
 * The version is read before and checked after the download (Microsoft, Google): a file changed in
 * between answers 409 `import_source_changed` rather than a statement about the wrong bytes.
 *
 * Price: `provider_proxy` per vendor call (at most three), `provider_proxy_mib` per started MiB
 * above the first, and `provenance_sign` for the statement. Vendor calls made before a failure are
 * still charged, as the proxy charges every call it forwards.
 */
import { assert, readJson } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { randomId, PROVENANCE_SITE as SITE } from '../../utils/ids.js';
import { price } from '../../utils/pricing.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { providerError } from '../registry.js';
import { providerDoName } from './provider-ids.js';
import { activeSigner, issuerName } from '../../services/issuer.js';
import { signProvenance } from '../../../packages/verify/src/issuer.js';
import { validateProvenancePayload } from '../../../packages/verify/src/provenance.js';
import { evaluateProviderAccess } from './access.js';
import { withProviderHold } from './hold.js';
import { PROXY_BASE_BYTES, PROXY_MAX_BYTES, checkThrottle, chooseInstallation, parseThrottleUntil, requireAdapterEnabled, vendorTokenFor } from './core.js';

const MAX_IMPORT_CALLS = 3;
const JSON_LIMIT = 256 * 1024;
const extraMib = bytes => (bytes > PROXY_BASE_BYTES ? Math.ceil((bytes - PROXY_BASE_BYTES) / PROXY_BASE_BYTES) : 0);

/** The most one import can cost (what is held before it and the dry-run quote). */
export const importMaxPrice = () => MAX_IMPORT_CALLS * price('provider_proxy') + extraMib(PROXY_MAX_BYTES) * price('provider_proxy_mib') + price('provenance_sign');

const invalid = message => assert(false, 'invalid_import', message, 400);
const str = (v, re, name) => { if (typeof v !== 'string' || !re.test(v)) invalid(`source.${name} is missing or malformed`); return v; };

/** Read a body up to `limit` bytes; larger answers 413 `import_too_large`. */
async function readBounded(response, limit) {
  const declared = Number(response.headers.get('Content-Length'));
  assert(!(declared > limit), 'import_too_large', `The file is larger than ${limit / (1024 * 1024)} MiB`, 413);
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const parts = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      assert(size <= limit, 'import_too_large', `The file is larger than ${limit / (1024 * 1024)} MiB`, 413);
      parts.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const all = new Uint8Array(size); let at = 0;
  for (const p of parts) { all.set(p, at); at += p.byteLength; }
  return all;
}

/** Throw what a vendor's refusal means for the import. */
async function refuseImport(adapter, response) {
  if (response.status === 429) assert(false, `${adapter.id}_throttled`, `${adapter.name} rate limit reached; try again later`, 429, { retry_after_s: Number(response.headers.get('Retry-After')) || 60 });
  let detail = {};
  try { detail = JSON.parse(new TextDecoder().decode(await readBounded(response, JSON_LIMIT))); } catch { /* keep empty */ }
  const message = String(detail?.message ?? detail?.error?.message ?? '').slice(0, 500);
  const err = providerError(adapter.id, response.status, { status: response.status, ...(message ? { message } : {}) });
  assert(false, err.code, err.error, response.status >= 500 || response.status < 400 ? 502 : response.status, { [adapter.id]: err[adapter.id] });
}

/** Vendor GETs for one import, each checked against the caller's grants as the proxy checks it. */
function session(adapter, env, auth, doId, install) {
  const tokens = new Map();
  const ctx = {
    calls: 0,
    async get(path, params = {}, { accept, extra = [], download } = {}) {
      assert(ctx.calls < MAX_IMPORT_CALLS, 'import_failed', 'Import needed more vendor calls than allowed', 502);
      const matched = adapter.matchRequest('GET', path, new URLSearchParams(params), null, install.repositories);
      assert(adapter.allowedHosts.has(new URL(matched.upstreamUrl).hostname), 'host_not_allowed', 'Upstream host is not in the provider allow-list', 403);
      evaluateProviderAccess(adapter, auth, matched.action, [...matched.resources, ...extra]);
      const key = JSON.stringify([matched.permissions, matched.repoId ?? null, Boolean(matched.userTokenRequired)]);
      if (!tokens.has(key)) tokens.set(key, await vendorTokenFor(adapter, env, doId, install, auth.account, matched));
      ctx.calls++;
      const send = (url, headers) => vendorFetch(env)(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': adapter.userAgent, ...headers } })
        .catch(() => assert(false, `${adapter.id}_unreachable`, `${adapter.name} could not be reached`, 502));
      let response = await send(matched.upstreamUrl, { Authorization: `Bearer ${tokens.get(key)}`, Accept: accept || adapter.defaultAccept || 'application/json' });
      const until = parseThrottleUntil(response, Date.now());
      if (until) await rpc(env.PROVIDERS_DO, doId, 'throttle-set', { until, reason: 'rate_limited' });
      if (download && response.status >= 300 && response.status < 400) {
        let next = null;
        try { next = new URL(response.headers.get('Location')); } catch { /* refused below */ }
        await response.body?.cancel();
        assert(next?.protocol === 'https:' && download(next.hostname), `${adapter.id}_redirect_not_allowed`, `${adapter.name} sent the download somewhere unexpected`, 502);
        // A pre-authorized download link: the vendor token is never sent to it.
        response = await send(next.href, {});
      }
      if (!response.ok) await refuseImport(adapter, response);
      return response;
    },
    async json(path, params, opts) {
      const bytes = await readBounded(await ctx.get(path, params, opts), JSON_LIMIT);
      try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { return assert(false, 'import_failed', 'The vendor answered something that is not JSON', 502); }
    },
    bytes: async (path, params, opts) => readBounded(await ctx.get(path, params, opts), PROXY_MAX_BYTES),
    /** A content-addressed public link the vendor named (a Gist file's `raw_url`): no token, no redirects. */
    async plain(url) {
      assert(ctx.calls < MAX_IMPORT_CALLS, 'import_failed', 'Import needed more vendor calls than allowed', 502);
      ctx.calls++;
      const response = await vendorFetch(env)(url, { method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(30_000), headers: { 'User-Agent': adapter.userAgent } })
        .catch(() => assert(false, `${adapter.id}_unreachable`, `${adapter.name} could not be reached`, 502));
      if (!response.ok) { await response.body?.cancel(); assert(false, 'import_failed', `${adapter.name} did not serve the file (${response.status})`, 502); }
      return readBounded(response, PROXY_MAX_BYTES);
    }
  };
  return ctx;
}

const TYPES = { html: 'text/html', htm: 'text/html', css: 'text/css', js: 'text/javascript', mjs: 'text/javascript', json: 'application/json', md: 'text/markdown', txt: 'text/plain',
  svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', pdf: 'application/pdf', csv: 'text/csv', xml: 'application/xml', wasm: 'application/wasm' };
const typeOf = path => TYPES[/\.([A-Za-z0-9]+)$/.exec(path)?.[1]?.toLowerCase()] ?? 'application/octet-stream';
const segments = path => path.split('/').map(encodeURIComponent).join('/');
const SHA = /^[0-9a-f]{40}$/;

async function githubSource(ctx, src, install) {
  const id = str(src.repository_id, /^\d{1,20}$/, 'repository_id');
  const path = str(src.path, /^(?!\/)(?!.*(?:^|\/)\.\.?(?:\/|$))[^\0]{1,255}$/, 'path');
  if (src.sha !== undefined) str(src.sha, SHA, 'sha');
  if (src.ref !== undefined) str(src.ref, /^(?!\/)[^\s\0~^:?*[\\]{1,200}$/, 'ref');
  if (src.sha === undefined && src.ref === undefined) invalid('Give source.sha, or source.ref to read at its current commit');
  const repo = Object.values(install.repositories || {}).find(r => String(r.id) === id);
  assert(repo, 'github_repo_not_in_installation', 'Repository is not accessible by this GitHub installation', 404);
  // A grant limited to refs sees the ref the caller named, never only the commit it resolved to.
  const extra = src.ref ? [`ref:${src.ref.startsWith('refs/') ? src.ref : `refs/heads/${src.ref}`}`] : [];
  // Resolving the ref and reading the blob serve reading this path: a grant limited to paths allows them for it.
  const scoped = [...extra, `path:${path}`];
  let sha = src.sha;
  if (!sha) {
    sha = new TextDecoder().decode(await ctx.bytes(`repositories/${id}/commits/${segments(src.ref)}`, {}, { accept: 'application/vnd.github.sha', extra: scoped })).trim();
    assert(SHA.test(sha), 'import_failed', 'GitHub did not name a commit for that ref', 502);
  }
  const meta = await ctx.json(`repositories/${id}/contents/${segments(path)}`, { ref: sha }, { accept: 'application/vnd.github+json', extra });
  assert(meta && !Array.isArray(meta) && meta.type === 'file', 'import_not_a_file', 'That path is not a file', 400);
  let bytes;
  if (meta.encoding === 'base64' && typeof meta.content === 'string' && meta.content) {
    bytes = Uint8Array.from(atob(meta.content.replace(/\s+/g, '')), c => c.charCodeAt(0));
  } else {
    assert(typeof meta.sha === 'string' && SHA.test(meta.sha), 'import_failed', 'GitHub did not name the file’s blob', 502);
    bytes = await ctx.bytes(`repositories/${id}/git/blobs/${meta.sha}`, {}, { accept: 'application/vnd.github.raw', extra: scoped });
  }
  return { bytes, media_type: typeOf(path), source: { kind: 'github.commit', repository: repo.full_name, repository_id: id, sha, path, ...(src.ref ? { ref: src.ref } : {}) } };
}

const RELEASE_DOWNLOAD = /(?:^|\.)githubusercontent\.com$/;

/** One asset of a published release: the tag resolved to its commit, then the asset by name. */
async function githubRelease(ctx, src, install) {
  const id = str(src.repository_id, /^\d{1,20}$/, 'repository_id');
  const tag = str(src.tag, /^(?!\/)(?!refs\/)[^\s\0~^:?*[\\]{1,200}$/, 'tag');
  const name = str(src.asset, /^[^\0/\\]{1,255}$/, 'asset');
  if (src.sha !== undefined || src.ref !== undefined || src.path !== undefined) invalid('A release source names repository_id, tag and asset only');
  const repo = Object.values(install.repositories || {}).find(r => String(r.id) === id);
  assert(repo, 'github_repo_not_in_installation', 'Repository is not accessible by this GitHub installation', 404);
  const extra = [`ref:refs/tags/${tag}`];
  const sha = new TextDecoder().decode(await ctx.bytes(`repositories/${id}/commits/${segments(`refs/tags/${tag}`)}`, {}, { accept: 'application/vnd.github.sha', extra })).trim();
  assert(SHA.test(sha), 'import_failed', 'GitHub did not name a commit for that tag', 502);
  const release = await ctx.json(`repositories/${id}/releases/tags/${segments(tag)}`, {}, { accept: 'application/vnd.github+json', extra });
  const asset = Array.isArray(release?.assets) ? release.assets.find(a => a?.name === name) : null;
  assert(asset && /^\d{1,20}$/.test(String(asset.id)), 'import_not_a_file', `Release ${tag} has no asset named ${name}`, 404);
  const bytes = await ctx.bytes(`repositories/${id}/releases/assets/${asset.id}`, {}, { accept: 'application/octet-stream', extra, download: host => RELEASE_DOWNLOAD.test(host) });
  const declared = String(asset.content_type || '').toLowerCase();
  return { bytes, media_type: declared && declared !== 'application/octet-stream' ? declared : typeOf(name), source: { kind: 'github.release', repository: repo.full_name, repository_id: id, sha, tag, asset: name } };
}

const GIST_RAW = 'gist.githubusercontent.com';

/** A Gist file's bytes: inline in the answer, or from its raw link when GitHub truncated it. */
async function gistBytes(ctx, file, id) {
  if (!file.truncated) {
    assert(typeof file.content === 'string', 'import_failed', 'GitHub did not send the Gist file', 502);
    return new TextEncoder().encode(file.content);
  }
  let raw = null;
  try { raw = new URL(file.raw_url); } catch { /* refused below */ }
  const parts = raw?.pathname.split('/') ?? [];
  // https://gist.githubusercontent.com/<owner>/<gist_id>/raw/<blob sha>/<file>
  assert(raw?.protocol === 'https:' && raw.hostname === GIST_RAW && !raw.search && parts[2] === id && parts[3] === 'raw' && SHA.test(parts[4] ?? ''),
    'github_redirect_not_allowed', 'GitHub named an unexpected link for the Gist file', 502);
  return ctx.plain(raw.href);
}

/**
 * One file of a Gist at a revision (the current one when none is given), read with the account's
 * GitHub user token as Gist writes are. GitHub inlines files up to 1 MiB; a larger one is read from
 * its `raw_url`, which names the file's blob by hash, without the token (one more call).
 */
async function githubGist(ctx, src) {
  const id = str(src.gist_id, /^[A-Za-z0-9]{1,64}$/, 'gist_id');
  if (src.revision !== undefined) str(src.revision, SHA, 'revision');
  if (src.file !== undefined) str(src.file, /^[^\0/\\]{1,255}$/, 'file');
  const gist = await ctx.json(src.revision ? `gists/${id}/${src.revision}` : `gists/${id}`, {}, { accept: 'application/vnd.github+json' });
  const revision = src.revision ?? gist?.history?.[0]?.version;
  assert(typeof revision === 'string' && SHA.test(revision), 'import_failed', 'GitHub did not name the Gist’s revision', 502);
  const files = gist?.files && typeof gist.files === 'object' ? Object.values(gist.files) : [];
  if (src.file === undefined && files.length !== 1) invalid('This Gist has several files; name one in source.file');
  const file = src.file === undefined ? files[0] : files.find(f => f?.filename === src.file);
  assert(file && typeof file.filename === 'string', 'import_not_a_file', `The Gist has no file named ${src.file}`, 404);
  const bytes = await gistBytes(ctx, file, id);
  const known = typeOf(file.filename);
  return { bytes, media_type: known !== 'application/octet-stream' ? known : String(file.type || known), source: { kind: 'github.gist', gist_id: id, revision, path: file.filename } };
}

/** GitHub sources: a Gist (`gist_id`), a release asset (`tag`), or a repository file at a commit. */
function githubSources(ctx, src, install) {
  if (src.gist_id !== undefined) return githubGist(ctx, src);
  return src.tag !== undefined ? githubRelease(ctx, src, install) : githubSource(ctx, src, install);
}

const GRAPH_DOWNLOAD = /(?:^|\.)(?:sharepoint\.com|sharepoint-df\.com|1drv\.com|livefilestore\.com|microsoftpersonalcontent\.com)$/;
const OFFICE = { docx: 'microsoft.word', xlsx: 'microsoft.excel', pptx: 'microsoft.powerpoint' };
const GRAPH_ID = /^[A-Za-z0-9!._-]{1,200}$/;

// Excel's own rule for sheet names: 1–31 characters, none of : \ / ? * [ ], not quoted.
const WORKSHEET = /^(?!')[^:\\/?*[\]\p{Cc}]{1,31}(?<!')$/u;

/** One cell as RFC 4180 CSV: quoted when it holds a comma, quote or line break. */
const csvCell = v => {
  const s = v === null || v === undefined ? '' : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** A worksheet's used range, values only, as CSV (one Graph call; at most 256 KiB of JSON). */
async function worksheetCsv(ctx, at, name) {
  const sheet = encodeURIComponent(name).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  const range = await ctx.json(`${at}/workbook/worksheets/${sheet}/usedRange(valuesOnly=true)`, { $select: 'values' });
  const rows = range?.values;
  assert(Array.isArray(rows) && rows.every(Array.isArray), 'import_failed', 'Microsoft did not answer the worksheet’s values', 502);
  return new TextEncoder().encode(rows.map(r => r.map(csvCell).join(',')).join('\r\n') + (rows.length ? '\r\n' : ''));
}

async function microsoftSource(ctx, src) {
  const drive = str(src.drive_id, GRAPH_ID, 'drive_id');
  const item = str(src.item_id, GRAPH_ID, 'item_id');
  const csv = src.format !== undefined;
  if (csv && src.format !== 'csv') invalid('source.format must be csv (one worksheet of an Excel workbook)');
  if (csv) str(src.worksheet, WORKSHEET, 'worksheet');
  else if (src.worksheet !== undefined) invalid('source.worksheet goes with "format": "csv"');
  const at = `drives/${drive}/items/${item}`;
  const select = { $select: 'id,name,eTag,file,parentReference' };
  const meta = await ctx.json(at, select);
  assert(meta?.file && typeof meta.eTag === 'string', 'import_not_a_file', 'That item is not a file', 400);
  const office = OFFICE[/\.([A-Za-z0-9]+)$/.exec(String(meta.name))?.[1]?.toLowerCase()];
  if (csv && office !== 'microsoft.excel') invalid('source.format csv is only for Excel workbooks (.xlsx)');
  const bytes = csv
    ? await worksheetCsv(ctx, at, src.worksheet)
    : await ctx.bytes(`${at}/content`, {}, { accept: '*/*', download: host => GRAPH_DOWNLOAD.test(host) });
  assert((await ctx.json(at, select))?.eTag === meta.eTag, 'import_source_changed', 'The file changed while it was read; try again', 409);
  const kind = office ?? (meta.parentReference?.driveType === 'documentLibrary' ? 'microsoft.sharepoint' : 'microsoft.onedrive');
  const source = { kind, drive_id: drive, item_id: item, version: meta.eTag, ...(csv ? { worksheet: src.worksheet } : {}) };
  return { bytes, media_type: csv ? 'text/csv' : String(meta.file.mimeType || typeOf(String(meta.name))), source };
}

const PDF = 'application/pdf';
const OOXML = 'application/vnd.openxmlformats-officedocument';
const NATIVE = {
  'application/vnd.google-apps.document': { kind: 'google.docs', formats: { pdf: PDF, html: 'text/html', markdown: 'text/markdown', text: 'text/plain', docx: `${OOXML}.wordprocessingml.document` } },
  'application/vnd.google-apps.spreadsheet': { kind: 'google.sheets', formats: { csv: 'text/csv', pdf: PDF, xlsx: `${OOXML}.spreadsheetml.sheet` } },
  'application/vnd.google-apps.presentation': { kind: 'google.slides', formats: { pdf: PDF, pptx: `${OOXML}.presentationml.presentation` } }
};

async function googleSource(ctx, src) {
  const id = str(src.file_id, /^[A-Za-z0-9_-]{10,200}$/, 'file_id');
  const fields = { fields: 'id,name,mimeType,headRevisionId,version', supportsAllDrives: 'true' };
  const meta = await ctx.json(`drive/v3/files/${id}`, fields);
  const native = NATIVE[meta?.mimeType];
  let bytes; let mediaType; let revision;
  if (native) {
    mediaType = native.formats[src.format];
    if (!mediaType) invalid(`source.format must be one of ${Object.keys(native.formats).join(', ')} for this file`);
    // Docs, Sheets and Slides have no stored revision to download: their version number changes with every edit.
    revision = String(meta.version ?? '');
    bytes = await ctx.bytes(`drive/v3/files/${id}/export`, { mimeType: mediaType }, { accept: '*/*' });
  } else {
    if (src.format !== undefined) invalid('source.format is only for Google Docs, Sheets and Slides');
    assert(typeof meta?.mimeType === 'string' && !meta.mimeType.startsWith('application/vnd.google-apps.') && meta.headRevisionId, 'import_not_a_file', 'That item is not a file with stored contents', 400);
    mediaType = meta.mimeType; revision = String(meta.headRevisionId);
    bytes = await ctx.bytes(`drive/v3/files/${id}`, { alt: 'media', supportsAllDrives: 'true' }, { accept: '*/*' });
  }
  assert(revision, 'import_failed', 'Google did not name the file’s version', 502);
  const again = await ctx.json(`drive/v3/files/${id}`, fields);
  assert(String(native ? again?.version : again?.headRevisionId) === revision, 'import_source_changed', 'The file changed while it was read; try again', 409);
  return { bytes, media_type: mediaType, source: { kind: native?.kind ?? 'google.drive', file_id: id, revision } };
}

const PHOTOS_ID = /^[A-Za-z0-9_-]{1,200}$/;
const PHOTOS_MEDIA = /^https:\/\/lh3\.googleusercontent\.com\/([A-Za-z0-9_\-/]+)$/;

/** The picked item in its session's list, or null; two pages at most. */
async function pickedItem(ctx, session, id) {
  let item = null; let pageToken;
  do {
    const page = await ctx.json('photospicker/v1/mediaItems', { sessionId: session, pageSize: '100', ...(pageToken ? { pageToken } : {}) });
    item = (Array.isArray(page?.mediaItems) ? page.mediaItems : []).find(m => m?.id === id) ?? null;
    pageToken = typeof page?.nextPageToken === 'string' && page.nextPageToken ? page.nextPageToken : undefined;
  } while (!item && pageToken && ctx.calls < MAX_IMPORT_CALLS - 1);
  return item;
}

/** A picked Photos item: find it in its session's list, then download the original. */
async function googlePhotos(ctx, src) {
  const session = str(src.picker_session_id, PHOTOS_ID, 'picker_session_id');
  const id = str(src.media_item_id, PHOTOS_ID, 'media_item_id');
  if (src.format !== undefined || src.file_id !== undefined) invalid('A Photos source takes only picker_session_id and media_item_id');
  const item = await pickedItem(ctx, session, id);
  assert(item, 'import_not_found', 'That item is not among the items picked in this Photos Picker session', 404);
  const path = PHOTOS_MEDIA.exec(String(item.mediaFile?.baseUrl ?? ''))?.[1];
  assert(path, 'import_failed', 'Google Photos named an unexpected download address', 502);
  // `=d` is the original photo with its metadata, `=dv` the original video.
  const bytes = await ctx.bytes(`photos/media/${path}=${item.type === 'VIDEO' ? 'dv' : 'd'}`, {}, { accept: '*/*' });
  const mediaType = String(item.mediaFile?.mimeType || typeOf(String(item.mediaFile?.filename ?? '')));
  return { bytes, media_type: mediaType, source: { kind: 'google.photos', media_item_id: id } };
}

const googleSources = (ctx, src) => (src.media_item_id !== undefined || src.picker_session_id !== undefined ? googlePhotos(ctx, src) : googleSource(ctx, src));

const SOURCES = Object.freeze({ github: githubSources, microsoft: microsoftSource, google: googleSources });

const hex = bytes => [...new Uint8Array(bytes)].map(b => b.toString(16).padStart(2, '0')).join('');

/** POST /api/v1/<vendor>/import { site, source, installation_id? } → the bytes, with DBA-Provenance. */
export async function importSource(adapter, request, env, auth) {
  requireAdapterEnabled(adapter, env);
  assert(auth.session || (auth.kind === 'device' && auth.device?.payload), 'forbidden', `Use a device or workload credential for ${adapter.audience}`, 403);
  const body = await readJson(request, 8 * 1024);
  assert(typeof body.site === 'string' && SITE.test(body.site), 'invalid_site', 'site must be the domain the content is published on, e.g. hashbin.org');
  if (!body.source || typeof body.source !== 'object' || Array.isArray(body.source)) invalid('source must be an object');
  return withProviderHold(env, auth.account, { provider: adapter.id, kind: 'provider_import', amount: importMaxPrice() }, async ({ installations, charge: settle }) => {
    const chosen = chooseInstallation(adapter, installations, body.installation_id);
    const doId = providerDoName(adapter.id, chosen.instance, chosen.id);
    const { install, throttle } = await rpc(env.PROVIDERS_DO, doId, 'get-install', {});
    assert(install && !install.revoked_at && !install.suspended, `${adapter.id}_not_installed`, `${adapter.name} installation ${chosen.id} is suspended or removed`, 409);
    checkThrottle(adapter, throttle, Date.now());

    const ctx = session(adapter, env, auth, doId, install);
    const charge = (amount, detail) => settle(amount, { provider: adapter.id, installation_id: install.id, calls: ctx.calls, ...detail });
    let got;
    try {
      got = await SOURCES[adapter.id](ctx, body.source, install);
    } catch (err) {
      if (ctx.calls) await charge(ctx.calls * price('provider_proxy'), { failed: err.code ?? 'error' });
      throw err;
    }
    const mediaType = String(got.media_type).split(';')[0].trim().toLowerCase();
    const payload = {
      iss: issuerName(env), aud: body.site, sub: auth.account, jti: randomId('prv'), iat: Math.floor(Date.now() / 1000),
      content: { sha256: hex(await crypto.subtle.digest('SHA-256', got.bytes)), size: got.bytes.byteLength, ...(mediaType.length <= 255 && /^[a-z0-9][^/\s]*\/[^/\s]+$/.test(mediaType) ? { media_type: mediaType } : {}) },
      source: { ...got.source, asserted_by: 'proxy' }
    };
    const problems = validateProvenancePayload(payload);
    if (problems.length && payload.content.media_type) { delete payload.content.media_type; }
    const remaining = validateProvenancePayload(payload);
    if (remaining.length) {
      await charge(ctx.calls * price('provider_proxy'), { failed: 'invalid_provenance' });
      assert(false, 'invalid_import', remaining.join('; '), 400, { problems: remaining });
    }
    const mib = extraMib(got.bytes.byteLength);
    const charged = await charge(ctx.calls * price('provider_proxy') + mib * price('provider_proxy_mib') + price('provenance_sign'), { kind: payload.source.kind, extra_mib: mib });
    const statement = await signProvenance(payload, await activeSigner(env));
    return new Response(got.bytes, {
      status: 200,
      headers: {
        'Content-Type': payload.content.media_type || 'application/octet-stream', 'DBA-Provenance': statement, 'DBA-Content-SHA256': payload.content.sha256,
        'DBA-Cost-Microdollars': String(charged.charged), 'DBA-Installation-Id': String(install.id), 'Cache-Control': 'no-store'
      }
    });
  });
}

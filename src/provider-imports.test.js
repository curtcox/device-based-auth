import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, meter } from '../test-utils/env.js';
import { OPERATIONS } from './utils/cost-policy.js';
import { createFakeGithub } from '../test-utils/fakes/github.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';
import { verifyProvenance } from '../packages/verify/src/provenance.js';
import { unb64u } from '../packages/verify/src/jose.js';
import { price } from './utils/pricing.js';
import { importMaxPrice } from './providers/platform/imports.js';

// POST /api/v1/<vendor>/import (STATUS B17 VX12; B12 GH5, B15 MS13, B16 GO12): one fixed version of
// one file, read with the caller's grant, answered with a proxy-asserted provenance statement.

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
const SHA = 'a94a8fe5ccb19ba61c4c0873d391e987982fbbd3';
const BLOB = 'b'.repeat(40);
let env; let t; const realNow = Date.now;
const PROXY = price('provider_proxy'); const SIGN = price('provenance_sign');

const hex = async text => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))].map(b => b.toString(16).padStart(2, '0')).join('');
const balance = async () => (await call(env, 'GET', '/api/v1/account', { auth: 'alice' })).body.balance_microdollars;

async function device(aud, grants) {
  const d = await newDevice();
  const { approve } = await enroll(env, 'alice', d, { aud: [aud], grants });
  expect(approve.status, JSON.stringify(approve.body)).toBe(200);
  return { importing: async (vendor, body) => { const path = `/api/v1/${vendor}/import`; return call(env, 'POST', path, { headers: await d.headers('POST', path, approve.body.credential), body }); } };
}

async function verified(res, text) {
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  const jwks = (await call(env, 'GET', '/.well-known/jwks.json')).body;
  const sha256 = await hex(text);
  expect(res.headers.get('DBA-Content-SHA256')).toBe(sha256);
  const statement = res.headers.get('DBA-Provenance');
  const { iss } = JSON.parse(new TextDecoder().decode(unb64u(statement.split('.')[1])));
  return (await verifyProvenance(statement, { jwks, issuer: iss, audience: 'hashbin.org', sha256 })).payload;
}

beforeEach(() => { t = Date.UTC(2026, 0, 15, 12); Date.now = () => t; });
afterEach(() => { Date.now = realNow; });

describe('GitHub imports (GH5)', () => {
  let gh;
  beforeEach(async () => {
    gh = await createFakeGithub({ now: () => t });
    gh.addInstallation({ id: 1001, repositories: [{ id: 101, full_name: 'acme/site', private: true, owner: { id: 5001 } }] });
    gh.addOAuthCode('code_alice_1', { user: { id: 42, login: 'alice-gh' }, installation_ids: [1001] });
    env = await testEnv({
      PROVIDER_FLAGS: JSON.stringify({ github_app: true }), GITHUB_APP_ID: gh.appId, GITHUB_APP_SLUG: 'dba-test-app', GITHUB_APP_PRIVATE_KEY: gh.appPrivateKeyPem,
      GITHUB_CLIENT_ID: gh.clientId, GITHUB_CLIENT_SECRET: gh.clientSecret, GITHUB_WEBHOOK_SECRET: gh.webhookSecret, PROVIDER_SEALING_KEYS: SEALING_KEY, PROVIDER_FETCH: gh.fetcher
    });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
    expect((await call(env, 'POST', '/api/v1/github/installations', { auth: 'alice', body: { installation_id: 1001, code: 'code_alice_1' } })).status).toBe(200);
    gh.on('GET', /^\/repositories\/101\/commits\/main$/, (u, headers) => new Response(headers.accept === 'application/vnd.github.sha' ? SHA : '{}', { status: 200 }));
    gh.on('GET', new RegExp(`^/repositories/101/contents/dist/index\\.html\\?ref=${SHA}$`), () => ({ type: 'file', sha: BLOB, encoding: 'base64', content: btoa('<h1>hi</h1>') }));
    gh.on('GET', new RegExp(`^/repositories/101/contents/dist/big\\.js\\?ref=${SHA}$`), () => ({ type: 'file', sha: BLOB, encoding: 'none', content: '' }));
    gh.on('GET', new RegExp(`^/repositories/101/git/blobs/${BLOB}$`), (u, headers) => new Response(headers.accept === 'application/vnd.github.raw' ? 'big file' : '{}'));
    gh.on('GET', new RegExp(`^/repositories/101/contents/dist\\?ref=${SHA}$`), () => [{ type: 'file', name: 'index.html' }]);
  });

  it('resolves a ref to its commit, reads the file there and signs a proxy-asserted statement', async () => {
    const { importing } = await device('github.com', [{ actions: ['github:contents:read'], resources: ['repo:101', 'path:dist/*', 'ref:refs/heads/main'] }]);
    const before = await balance();
    const m = meter(env); m.reset();
    const res = await importing('github', { site: 'hashbin.org', source: { repository_id: '101', path: 'dist/index.html', ref: 'main' } });
    // Priced as its parts: within the counts of two proxy calls and one statement.
    const counts = m.read();
    for (const k of ['doRequests', 'rowWrites']) expect(counts[k]).toBeLessThanOrEqual(2 * OPERATIONS.provider_proxy[k] + OPERATIONS.provenance_sign[k]);
    expect(res.body).toBe('<h1>hi</h1>');
    expect(res.headers.get('Content-Type')).toBe('text/html');
    const payload = await verified(res, '<h1>hi</h1>');
    expect(payload.source).toEqual({ kind: 'github.commit', asserted_by: 'proxy', repository: 'acme/site', repository_id: '101', sha: SHA, path: 'dist/index.html', ref: 'main' });
    expect(payload.content).toMatchObject({ size: 11, media_type: 'text/html' });
    // Two vendor calls and the statement.
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(2 * PROXY + SIGN);
    expect(before - await balance()).toBe(2 * PROXY + SIGN);

    // Files GitHub does not inline come from the blob, at a given commit with no ref to resolve.
    const big = await importing('github', { site: 'hashbin.org', source: { repository_id: '101', path: 'dist/big.js', sha: SHA, ref: 'main' } });
    expect(big.body).toBe('big file');
    expect((await verified(big, 'big file')).content.media_type).toBe('text/javascript');
  });

  it('refuses paths outside the grant before calling GitHub, directories, and malformed sources', async () => {
    const { importing } = await device('github.com', [{ actions: ['github:contents:read'], resources: ['repo:101', 'path:docs/*'] }]);
    const wide = await device('github.com', [{ actions: ['github:contents:read'], resources: ['repo:101'] }]);
    const before = await balance();
    const outside = await importing('github', { site: 'hashbin.org', source: { repository_id: '101', path: 'dist/index.html', sha: SHA } });
    expect(outside.status).toBe(403);
    expect(await balance()).toBe(before);
    const dir = await wide.importing('github', { site: 'hashbin.org', source: { repository_id: '101', path: 'dist', sha: SHA } });
    expect(dir.body.code).toBe('import_not_a_file');
    expect(before - await balance()).toBe(PROXY);
    for (const source of [{ repository_id: '101', path: '../etc/passwd', sha: SHA }, { repository_id: '101', path: 'a' }, { repository_id: 'acme/site', path: 'a', sha: SHA }, { repository_id: '101', path: 'a', sha: 'main' }]) {
      expect((await wide.importing('github', { site: 'hashbin.org', source })).body.code).toBe('invalid_import');
    }
    expect((await wide.importing('github', { site: 'Not A Site', source: {} })).body.code).toBe('invalid_site');
  });

  it('imports a release asset at its tag\'s commit, downloading it without the token', async () => {
    const downloads = [];
    const base = env.PROVIDER_FETCH;
    env.PROVIDER_FETCH = async (url, init) => {
      if (new URL(url).hostname === 'release-assets.githubusercontent.com') { downloads.push(init.headers); return new Response('zip bytes'); }
      return base(url, init);
    };
    gh.on('GET', /^\/repositories\/101\/commits\/refs\/tags\/v1\.2$/, (u, headers) => new Response(headers.accept === 'application/vnd.github.sha' ? SHA : '{}'));
    gh.on('GET', /^\/repositories\/101\/releases\/tags\/v1\.2$/, () => ({ id: 9, tag_name: 'v1.2', assets: [{ id: 77, name: 'site.zip', content_type: 'application/zip' }, { id: 78, name: 'notes.md', content_type: 'application/octet-stream' }] }));
    gh.on('GET', /^\/repositories\/101\/releases\/assets\/77$/, () => new Response(null, { status: 302, headers: { Location: 'https://release-assets.githubusercontent.com/x?sig=1' } }));
    const { importing } = await device('github.com', [{ actions: ['github:contents:read'], resources: ['repo:101', 'ref:refs/tags/v*'] }]);
    const res = await importing('github', { site: 'hashbin.org', source: { repository_id: '101', tag: 'v1.2', asset: 'site.zip' } });
    expect(res.headers.get('Content-Type')).toBe('application/zip');
    const payload = await verified(res, 'zip bytes');
    expect(payload.source).toEqual({ kind: 'github.release', asserted_by: 'proxy', repository: 'acme/site', repository_id: '101', sha: SHA, tag: 'v1.2', asset: 'site.zip' });
    expect(downloads[0].Authorization).toBeUndefined();
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(3 * PROXY + SIGN);

    expect((await importing('github', { site: 'hashbin.org', source: { repository_id: '101', tag: 'v1.2', asset: 'missing.zip' } })).body.code).toBe('import_not_a_file');
    const branchOnly = await device('github.com', [{ actions: ['github:contents:read'], resources: ['repo:101', 'ref:refs/heads/main'] }]);
    expect((await branchOnly.importing('github', { site: 'hashbin.org', source: { repository_id: '101', tag: 'v1.2', asset: 'site.zip' } })).status).toBe(403);
    expect((await importing('github', { site: 'hashbin.org', source: { repository_id: '101', tag: 'v1.2', asset: 'site.zip', sha: SHA } })).body.code).toBe('invalid_import');
  });

  it('imports one file of a Gist at a revision with the account\'s user token', async () => {
    const REV = 'c'.repeat(40);
    const files = { 'notes.md': { filename: 'notes.md', type: 'text/markdown', content: '# notes' }, 'big.txt': { filename: 'big.txt', truncated: true, content: 'x', raw_url: `https://gist.githubusercontent.com/alice-gh/abc123/raw/${BLOB}/big.txt` },
      'odd.txt': { filename: 'odd.txt', truncated: true, content: 'x', raw_url: `https://example.com/alice-gh/abc123/raw/${BLOB}/odd.txt` } };
    const downloads = [];
    const base = env.PROVIDER_FETCH;
    env.PROVIDER_FETCH = async (url, init) => {
      if (new URL(url).hostname === 'gist.githubusercontent.com') { downloads.push(init.headers); return new Response('big gist'); }
      return base(url, init);
    };
    gh.on('GET', /^\/gists\/abc123$/, () => ({ id: 'abc123', files, history: [{ version: REV }] }));
    gh.on('GET', new RegExp(`^/gists/abc123/${REV}$`), () => ({ id: 'abc123', files: { 'notes.md': files['notes.md'] } }));
    const { importing } = await device('github.com', [{ actions: ['github:gists:read'], resources: ['*'] }]);
    const res = await importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123', file: 'notes.md' } });
    expect((await verified(res, '# notes')).source).toEqual({ kind: 'github.gist', asserted_by: 'proxy', gist_id: 'abc123', revision: REV, path: 'notes.md' });
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(PROXY + SIGN);
    // A one-file Gist needs no file name; a pinned revision is read at that revision.
    const pinned = await importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123', revision: REV } });
    expect((await verified(pinned, '# notes')).source.revision).toBe(REV);
    expect((await importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123' } })).body.code).toBe('invalid_import');
    // A file GitHub truncates (over 1 MiB) is read from its raw_url, without the token.
    const big = await importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123', file: 'big.txt' } });
    expect((await verified(big, 'big gist')).source.path).toBe('big.txt');
    expect(downloads[0].Authorization).toBeUndefined();
    expect(Number(big.headers.get('DBA-Cost-Microdollars'))).toBe(2 * PROXY + SIGN);
    expect((await importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123', file: 'odd.txt' } })).body.code).toBe('github_redirect_not_allowed');
    expect(downloads).toHaveLength(1);
    const reader = await device('github.com', [{ actions: ['github:contents:read'], resources: ['*'] }]);
    expect((await reader.importing('github', { site: 'hashbin.org', source: { gist_id: 'abc123', file: 'notes.md' } })).status).toBe(403);
  });

  it('quotes the most an import can cost', async () => {
    const quote = await call(env, 'POST', '/api/v1/github/import?dry_run=1', { auth: 'alice', body: {} });
    expect(quote.body).toMatchObject({ op: 'provider_import', price_microdollars: importMaxPrice() });
    expect(importMaxPrice()).toBe(3 * PROXY + 9 * price('provider_proxy_mib') + SIGN);
  });
});

describe('Microsoft and Google imports (MS13, GO12)', () => {
  let graph; let google; let downloads;
  beforeEach(async () => {
    graph = createFakeGraph({ now: () => t });
    google = createFakeGoogle({ now: () => t });
    graph.addCode('ms_code_1'); google.addCode('go_code_1');
    downloads = [];
    env = await testEnv({
      PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true, google_operator_client: true }),
      MS_OPERATOR_CLIENT_ID: graph.clientId, MS_OPERATOR_CLIENT_SECRET: graph.clientSecret, MS_OPERATOR_REDIRECT_URI: 'https://devicebasedauth.org/callback/microsoft',
      GOOGLE_OPERATOR_CLIENT_ID: google.clientId, GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret, GOOGLE_OPERATOR_REDIRECT_URI: 'https://devicebasedauth.org/callback/google',
      PROVIDER_SEALING_KEYS: SEALING_KEY,
      PROVIDER_FETCH: async (url, init) => {
        if (new URL(url).hostname === 'contoso.sharepoint.com') { downloads.push(init.headers); return new Response('quarterly numbers'); }
        return (await graph.fetcher(url, init)) ?? (await google.fetcher(url, init));
      }
    });
    await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
    expect((await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_code_1' } })).status).toBe(200);
    expect((await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_code_1' } })).status).toBe(200);
  });

  it('reads a drive item at its eTag through the pre-authorized download, without the token', async () => {
    const etag = '"{A1},3"';
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it9\?/, () => ({ id: 'it9', name: 'Q1.xlsx', eTag: etag, file: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }, parentReference: { driveType: 'documentLibrary' } }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it9\/content$/, () => new Response(null, { status: 302, headers: { Location: 'https://contoso.sharepoint.com/_layouts/download.aspx?tempauth=x' } }));
    const { importing } = await device('graph.microsoft.com', [{ actions: ['ms:files:read'], resources: ['drive:drv1'] }]);
    const res = await importing('microsoft', { site: 'hashbin.org', source: { drive_id: 'drv1', item_id: 'it9' } });
    expect(res.body).toBe('quarterly numbers');
    const payload = await verified(res, 'quarterly numbers');
    expect(payload.source).toEqual({ kind: 'microsoft.excel', asserted_by: 'proxy', drive_id: 'drv1', item_id: 'it9', version: '"{A1},3"' });
    expect(downloads[0].Authorization).toBeUndefined();
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(3 * PROXY + SIGN);

    // Changed between the reads: no statement, the calls are still charged.
    let reads = 0;
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it8\?/, () => ({ id: 'it8', name: 'x.txt', eTag: `"{B2},${++reads}"`, file: {} }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it8\/content$/, () => new Response('x'));
    const before = await balance();
    const changed = await importing('microsoft', { site: 'hashbin.org', source: { drive_id: 'drv1', item_id: 'it8' } });
    expect(changed.status).toBe(409);
    expect(changed.body.code).toBe('import_source_changed');
    expect(before - await balance()).toBe(3 * PROXY);

    // A download sent anywhere but Microsoft's storage is refused.
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it7\?/, () => ({ id: 'it7', name: 'y.txt', eTag: '"e"', file: {} }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/it7\/content$/, () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }));
    expect((await importing('microsoft', { site: 'hashbin.org', source: { drive_id: 'drv1', item_id: 'it7' } })).body.code).toBe('microsoft_redirect_not_allowed');
  });

  it('exports one Excel worksheet as CSV, values only, at the workbook\'s eTag', async () => {
    const etag = '"{C3},5"';
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/bk1\?/, () => ({ id: 'bk1', name: 'Ops.xlsx', eTag: etag, file: { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' } }));
    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/bk1\/workbook\/worksheets\/Open%20%28now%29\/usedRange\(valuesOnly=true\)\?/, () => ({ values: [['id', 'title', 'open'], [7, 'Disk, full', true], [8, 'Say "hi"\nagain', false], [9, '', null]] }));
    const { importing } = await device('graph.microsoft.com', [{ actions: ['ms:files:read'], resources: ['drive:drv1'] }]);
    const res = await importing('microsoft', { site: 'hashbin.org', source: { drive_id: 'drv1', item_id: 'bk1', format: 'csv', worksheet: 'Open (now)' } });
    const csv = 'id,title,open\r\n7,"Disk, full",TRUE\r\n8,"Say ""hi""\nagain",FALSE\r\n9,,\r\n';
    expect(res.body).toBe(csv);
    const payload = await verified(res, csv);
    expect(payload.content.media_type).toBe('text/csv');
    expect(payload.source).toEqual({ kind: 'microsoft.excel', asserted_by: 'proxy', drive_id: 'drv1', item_id: 'bk1', version: etag, worksheet: 'Open (now)' });
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(3 * PROXY + SIGN);

    graph.on('GET', /^\/v1\.0\/drives\/drv1\/items\/doc1\?/, () => ({ id: 'doc1', name: 'Notes.docx', eTag: '"d"', file: {} }));
    for (const [source, code] of [
      [{ drive_id: 'drv1', item_id: 'doc1', format: 'csv', worksheet: 'Sheet1' }, 'invalid_import'],
      [{ drive_id: 'drv1', item_id: 'bk1', format: 'pdf', worksheet: 'Sheet1' }, 'invalid_import'],
      [{ drive_id: 'drv1', item_id: 'bk1', format: 'csv' }, 'invalid_import'],
      [{ drive_id: 'drv1', item_id: 'bk1', format: 'csv', worksheet: 'a/b' }, 'invalid_import'],
      [{ drive_id: 'drv1', item_id: 'bk1', worksheet: 'Sheet1' }, 'invalid_import']
    ]) expect((await importing('microsoft', { site: 'hashbin.org', source })).body.code).toBe(code);
  });

  it('exports Docs at their version and downloads stored files at their head revision', async () => {
    const DOC = '1AbCdEfGhIjKlMnOp'; const PIC = '1ZyXwVuTsRqPoNmLk';
    google.on('GET', new RegExp(`^/drive/v3/files/${DOC}\\?`), () => ({ id: DOC, name: 'Plan', mimeType: 'application/vnd.google-apps.document', version: '42' }));
    google.on('GET', new RegExp(`^/drive/v3/files/${DOC}/export\\?mimeType=text%2Fmarkdown$`), () => new Response('# Plan'));
    google.on('GET', new RegExp(`^/drive/v3/files/${PIC}\\?alt=media`), () => new Response('PNGDATA'));
    google.on('GET', new RegExp(`^/drive/v3/files/${PIC}\\?fields`), () => ({ id: PIC, name: 'a.png', mimeType: 'image/png', headRevisionId: '0B-rev7' }));
    const { importing } = await device('googleapis.com', [{ actions: ['google:drive:read'], resources: [`file:${DOC}`, `file:${PIC}`] }]);
    const doc = await importing('google', { site: 'hashbin.org', source: { file_id: DOC, format: 'markdown' } });
    expect(doc.body).toBe('# Plan');
    expect((await verified(doc, '# Plan')).source).toEqual({ kind: 'google.docs', asserted_by: 'proxy', file_id: DOC, revision: '42' });
    const pic = await importing('google', { site: 'hashbin.org', source: { file_id: PIC } });
    const payload = await verified(pic, 'PNGDATA');
    expect(payload.source).toEqual({ kind: 'google.drive', asserted_by: 'proxy', file_id: PIC, revision: '0B-rev7' });
    expect(payload.content.media_type).toBe('image/png');
    expect((await importing('google', { site: 'hashbin.org', source: { file_id: DOC, format: 'exe' } })).body.code).toBe('invalid_import');
    expect((await importing('google', { site: 'hashbin.org', source: { file_id: PIC, format: 'pdf' } })).body.code).toBe('invalid_import');
  });

  it('imports a photo picked in a Photos Picker session in its original form', async () => {
    const item = (id, path, type = 'PHOTO') => ({ id, type, mediaFile: { baseUrl: `https://lh3.googleusercontent.com/ppa/${path}`, mimeType: type === 'VIDEO' ? 'video/mp4' : 'image/jpeg', filename: `${id}.jpg` } });
    google.on('GET', /^\/v1\/mediaItems\?sessionId=ses1&pageSize=100$/, () => ({ mediaItems: [item('p1', 'AAA')], nextPageToken: 'pg2' }));
    google.on('GET', /^\/v1\/mediaItems\?sessionId=ses1&pageSize=100&pageToken=pg2$/, () => ({ mediaItems: [item('p2', 'BBB'), item('v1', 'CCC', 'VIDEO')] }));
    google.on('GET', /^\/ppa\/BBB=d$/, () => new Response('JPEGDATA'));
    google.on('GET', /^\/ppa\/CCC=dv$/, () => new Response('MP4DATA'));
    const { importing } = await device('googleapis.com', [{ actions: ['google:photos:read'], resources: ['*'] }]);
    const res = await importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses1', media_item_id: 'p2' } });
    expect(res.status).toBe(200);
    const payload = await verified(res, 'JPEGDATA');
    expect(payload.source).toEqual({ kind: 'google.photos', asserted_by: 'proxy', media_item_id: 'p2' });
    expect(payload.content.media_type).toBe('image/jpeg');
    expect(Number(res.headers.get('DBA-Cost-Microdollars'))).toBe(3 * PROXY + SIGN);
    const media = google.requests.filter(r => r.url.startsWith('https://lh3.googleusercontent.com/'));
    expect(media[0].headers.authorization).toMatch(/^Bearer /);
    const video = await importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses1', media_item_id: 'v1' } });
    expect((await verified(video, 'MP4DATA')).content.media_type).toBe('video/mp4');

    // Not picked: 404 after the two list pages, which are charged.
    const before = await balance();
    const missing = await importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses1', media_item_id: 'nope' } });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe('import_not_found');
    expect(before - await balance()).toBe(2 * PROXY);
    expect((await importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses1', media_item_id: 'p2', format: 'pdf' } })).body.code).toBe('invalid_import');

    // A download address off lh3.googleusercontent.com is refused before any download.
    google.on('GET', /^\/v1\/mediaItems\?sessionId=ses2&/, () => ({ mediaItems: [{ id: 'x', type: 'PHOTO', mediaFile: { baseUrl: 'https://evil.example/x', mimeType: 'image/png' } }] }));
    expect((await importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses2', media_item_id: 'x' } })).body.code).toBe('import_failed');

    // A Drive grant does not cover Photos.
    const drive = await device('googleapis.com', [{ actions: ['google:drive:read'], resources: ['file:1AbCdEfGhIjKlMnOp'] }]);
    expect((await drive.importing('google', { site: 'hashbin.org', source: { picker_session_id: 'ses1', media_item_id: 'p2' } })).status).toBe(403);
  });
});

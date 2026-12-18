// The docs build (scripts/build-docs.mjs, todo/interactive_docs.md DX1, DX2, DX5): no broken
// links, nothing out of date, and full coverage of the API.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { buildSite, driftProblems } from '../packages/docs-kit/node/index.mjs';
import { kitFiles } from '../packages/docs-kit/node/release.mjs';
import { splitArgs } from '../packages/docs-kit/node/errors.mjs';
import { readHtmlPage } from '../packages/docs-kit/node/html-meta.mjs';
import { runnerSite } from '../packages/docs-kit/node/runner-site.mjs';
import { docsConfig, groupOf, runnerSiteOptions, RUNNER_ORIGIN } from './docs-config.mjs';
import { API_ROUTES } from '../src/index.js';
import { ruleFor } from './check-file-sizes.mjs';

const config = docsConfig();
const built = buildSite(config);

describe('docs build', () => {
  it('has no broken links or invalid entries', () => {
    expect(built.problems).toEqual([]);
  });
  it('matches the committed files (run node scripts/build-docs.mjs)', () => {
    const files = new Map(built.files);
    for (const [path, content] of kitFiles(config.root)) files.set(path, content);
    for (const [path, content] of runnerSite(runnerSiteOptions())) files.set(`runner-site/${path}`, content);
    expect(driftProblems(config, files)).toEqual([]);
  });
  it('documents every operation in the OpenAPI document, on a named reference page', () => {
    const ids = new Set(built.entries.filter(entry => entry.kind === 'operation').map(entry => entry.id));
    for (const [, methods] of Object.entries(config.openapi.paths)) for (const op of Object.values(methods)) expect(ids.has(`dba:op/${op.operationId}`), op.operationId).toBe(true);
    for (const route of API_ROUTES.filter(route => !route.path.startsWith('/webhooks/'))) expect(Object.keys(config.referenceGroups)).toContain(groupOf(route.path));
  });
  it('links each billable operation to its price', () => {
    for (const entry of built.entries.filter(entry => entry.kind === 'operation' && entry.billable)) {
      expect(entry.links.uses).toContain(entry.billable);
      expect(built.entries.find(other => other.id === entry.billable)).toBeTruthy();
    }
  });
  it('has an entry for every error code thrown in the source, and every price', () => {
    const codes = built.entries.filter(entry => entry.kind === 'error').map(entry => entry.title);
    for (const code of ['insufficient_balance', 'replayed_proof', 'idempotency_key_reused', 'agent_key_cap_reached']) expect(codes).toContain(code);
    expect(built.entries.filter(entry => entry.kind === 'price').length).toBeGreaterThan(30);
  });
  it('keeps every generated file under its size limit', () => {
    // The repository's own per-path limits (64 KiB for pages and data, 160 KiB for the LLM files).
    for (const [path, content] of built.files) expect(Buffer.byteLength(content), path).toBeLessThanOrEqual(ruleFor(path).limit);
  });
  it('gives every hand-written docs page metadata and a summary', () => {
    const guides = built.entries.filter(entry => entry.kind === 'guide');
    expect(guides.length).toBeGreaterThanOrEqual(8);
    for (const guide of guides) expect(guide.summary.length, guide.id).toBeGreaterThan(20);
  });
  it('indexes error codes, paths and CLI commands as exact tokens', () => {
    const head = JSON.parse(built.files.get('frontend/docs/search-index.json'));
    const records = head.shards ? head.shards.flatMap(path => JSON.parse(built.files.get(`frontend${path}`)).records) : head.records;
    const exact = new Set(records.flatMap(record => record.exact || []));
    for (const token of ['insufficient_balance', 'GET /api/v1/whoami', 'dba enroll']) expect(exact.has(token), token).toBe(true);
    expect(head.siblings).toEqual(['https://hashbin.org', 'https://cronly.org', 'https://subetha.us']);
  });
  it('serves the index and manifest to the other sites', () => {
    const headers = readFileSync(new URL('../frontend/_headers', import.meta.url), 'utf8');
    expect(headers).toMatch(/\/docs\/search-index\*\n {2}Access-Control-Allow-Origin: \*/);
    expect(headers).toMatch(/\/docs\/manifest\*\n {2}Access-Control-Allow-Origin: \*/);
  });
});

describe('docs for agents (DX10)', () => {
  it('puts every concept and example in llms-docs.txt and indexes every entry in llms-docs-index.txt', () => {
    const { files, entries } = buildSite(docsConfig());
    const text = files.get('frontend/llms-docs.txt');
    const index = files.get('frontend/llms-docs-index.txt');
    for (const entry of entries) expect(index, entry.id).toContain(`- ${entry.id}: `);
    expect(text).toContain('https://devicebasedauth.org/llms-docs-index.txt');
    expect(text).not.toContain('## Index of every entry');
    for (const entry of entries.filter(e => e.kind === 'concept' || e.kind === 'example')) expect(text).toContain(`### ${entry.title} (${entry.id})`);
    expect(text).toContain('GET {{sites.dba}}/api/v1/whoami');
    expect(text).not.toMatch(/\]\(\/docs\//);
    expect(readFileSync('frontend/llms.txt', 'utf8')).toContain('https://devicebasedauth.org/llms-docs.txt');
  });
});

describe('docs coverage (DX11)', () => {
  it('reports operations no example calls, unused concepts and unhinted errors', () => {
    const { files, entries } = buildSite(docsConfig());
    const report = JSON.parse(files.get('frontend/docs/coverage.json'));
    const ops = entries.filter(e => e.kind === 'operation' && e.site === 'dba');
    expect(report.operations_with_examples.total).toBe(ops.length);
    expect(report.operations_with_examples.missing).not.toContain('dba:op/get_api_v1_whoami');
    expect(report.operations_with_examples.missing).toContain('dba:op/post_api_v1_enrollments_approve');
    expect(report.operations_with_examples.covered + report.operations_with_examples.missing.length).toBe(ops.length);
    expect(report.examples.total).toBe(entries.filter(e => e.kind === 'example').length);
    expect(report.errors_with_hints.missing).not.toContain('dba:error/insufficient_balance');
    expect(files.get('frontend/docs/coverage.html')).toContain('Docs coverage');
  });
});

describe('docs kit node helpers', () => {
  it('splits call arguments around nested brackets and quotes', () => {
    expect(splitArgs("a(b, c), 'x, y', `t ${1}`, 400)").args).toEqual(['a(b, c)', "'x, y'", '`t ${1}`', '400']);
  });
  it('reads page metadata, sections and references', () => {
    const page = readHtmlPage('<title>T — site</title><main><h2>One</h2><p>a &amp; b</p><h2 id="x">Two</h2><a data-ref="dba:concept/grant">g</a><h3>One</h3></main>', 't.html');
    expect(page.title).toBe('T');
    expect(page.sections.map(section => section.id)).toEqual(['one', 'x', 'one-2']);
    expect(page.sections[0].text).toBe('a & b');
    expect(page.refs).toEqual(['dba:concept/grant']);
  });
});

describe('runner site', () => {
  const site = runnerSite(runnerSiteOptions());
  it('gives the code frame no network and lets it be framed only under the runner and the docs', () => {
    const headers = site.get('_headers');
    const code = /\/code\.html\n {2}Content-Security-Policy: ([^\n]+)/.exec(headers)[1];
    expect(headers).toContain(`\n/code\n  Content-Security-Policy: ${code}\n`);
    expect(code).toMatch(/^sandbox allow-scripts;/);
    expect(code).toContain("connect-src 'none'");
    expect(code).toContain('script-src https://dba-run.dev/code.js blob:');
    expect(code).toContain('frame-ancestors https://dba-run.dev https://devicebasedauth.org https://hashbin.org https://cronly.org https://subetha.us');
    const trusted = /\n\/\n {2}Content-Security-Policy: ([^\n]+)/.exec(headers)[1];
    expect(trusted).toContain('frame-ancestors https://devicebasedauth.org https://hashbin.org https://cronly.org https://subetha.us');
    expect(trusted).toContain('connect-src \'self\' https://devicebasedauth.org https://hashbin.org https://cronly.org https://subetha.us https://status.devicebasedauth.org');
    // Rules for documents never overlap (both policies would apply).
    expect(headers).not.toMatch(/^\/\*$/m);
  });
  it('lists the four docs origins and production preview sites', () => {
    const config = JSON.parse(site.get('config.json'));
    expect(config.docs_origins).toEqual(['https://devicebasedauth.org', 'https://hashbin.org', 'https://cronly.org', 'https://subetha.us']);
    expect(config.preview_sites.dba).toBe('https://devicebasedauth.org');
    expect(config.audiences).toEqual({ dba: 'devicebasedauth.org', hashbin: 'hashbin.org', cronly: 'cronly.org', subetha: 'subetha.us' });
  });
  it('is deployed from runner-site/ to the runner origin, only when enabled', () => {
    const toml = readFileSync('wrangler.runner.toml', 'utf8');
    expect(toml).toContain('directory = "./runner-site"');
    expect(toml).toContain(`pattern = "${new URL(RUNNER_ORIGIN).host}", custom_domain = true`);
    expect(toml).not.toMatch(/^main\s*=/m);
    expect(readFileSync('.github/workflows/deploy.yml', 'utf8')).toMatch(/if: vars\.DBA_RUNNER_DEPLOY_ENABLED == 'true'\n\s+run: npx wrangler deploy --config wrangler\.runner\.toml/);
  });
});

/**
 * Builds a site's docs (todo/interactive_docs.md §3, §6): reads its sources, links them, renders
 * the kit's pages and emits the dba-docs/1 manifest and the search index. Nothing is written
 * here; writeOutputs() and checkOutputs() do that, so a drift test can rebuild and compare.
 */
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { makeId, parseId, slugify, slugOf } from '../src/ids.js';
import { splitFrontMatter } from '../src/front-matter.js';
import { addReverseLinks, manifestProblems, createResolver, FORMAT } from '../src/manifest.js';
import { INDEX_FORMAT } from '../src/search.js';
import { readHtmlPage } from './html-meta.mjs';
import { renderOperation, publicEntry } from './reference.mjs';
import { conceptPage, listSection, listToc } from './pages.mjs';
import { exampleEntries, examplePage, exampleBundle } from './examples.mjs';
import { escapeHtml } from '../src/escape.js';
import { llmsDocs, llmsDocsIndex } from './llms.mjs';
import { coverageReport, coverageBody } from './coverage.mjs';

export const KIT_VERSION = '1.0.6';
/** Generated files stay under the 64 KiB data and markup limits with room to spare. */
export const SHARD_BYTES = 60 * 1024;
const LIST_PAGES = { error: ['errors', 'Error codes', 'Every error code the API returns, its HTTP status and what to do.'], price: ['prices', 'Prices', 'Every priced operation, in integer micro-dollars (µ$).'], tool: ['tools', 'MCP tools', 'Every tool on the MCP server.'], cli: ['cli', 'CLI commands', 'Every command of the CLI.'], vendor: ['vendors', 'Vendors', 'Each vendor and what of it the site uses.'] };

const listFiles = (dir, extension) => existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith(extension) && statSync(join(dir, name)).isFile()).sort() : [];

/**
 * Concept entries from docs/concepts/*.md.
 * @param {string} dir absolute path
 * @param {string} site
 * @returns {object[]}
 */
export function loadConcepts(dir, site) {
  return listFiles(dir, '.md').filter(name => name !== 'README.md').map(name => {
    const { data, body } = splitFrontMatter(readFileSync(join(dir, name), 'utf8'), name);
    const slug = name.replace(/\.md$/, '');
    const id = data.id || makeId(site, 'concept', slug);
    if (id !== makeId(site, 'concept', slug)) throw new Error(`${name}: id ${id} does not match the file name`);
    const links = {};
    for (const type of ['uses', 'explains', 'see_also', 'requires']) if (Array.isArray(data.links?.[type]) && data.links[type].length) links[type] = [...data.links[type]];
    return {
      id, kind: 'concept', site, title: String(data.title || slug), summary: String(data.summary || ''), url: `/docs/concepts/${slug}.html`,
      status: data.status || 'stable', links, ...(data.vendors ? { facets: { vendors: data.vendors } } : {}),
      _render: { body, spec: data.spec || null, file: name }
    };
  });
}

/**
 * Guide entries and page records from hand-written HTML pages that carry a dba-docs block.
 * @param {string} dir absolute path
 * @param {(file: string) => string} urlFor page URL for a file name
 * @param {string} site
 * @returns {{ entries: object[], pages: object[] }}
 */
export function loadHtmlPages(dir, urlFor, site) {
  const entries = []; const pages = [];
  for (const name of listFiles(dir, '.html')) {
    const page = readHtmlPage(readFileSync(join(dir, name), 'utf8'), name);
    const url = urlFor(name);
    pages.push({ ...page, file: name, url });
    if (!page.meta) continue;
    const meta = page.meta;
    const parsed = parseId(meta.id);
    if (!parsed || parsed.site !== site) throw new Error(`${name}: dba-docs id ${meta.id} is not a ${site} id`);
    entries.push({
      id: meta.id, kind: parsed.kind, site, title: meta.title || page.title, summary: meta.summary || page.description,
      url, status: meta.status || 'stable', links: meta.links || {}, ...(meta.facets ? { facets: meta.facets } : {}),
      _render: { page }
    });
  }
  return { entries, pages };
}

/** Split records into shards of at most SHARD_BYTES of JSON. */
export function shard(records, wrap) {
  const shards = []; let current = [];
  const size = list => Buffer.byteLength(JSON.stringify(wrap(list)));
  for (const record of records) {
    current.push(record);
    if (current.length > 1 && size(current) > SHARD_BYTES) { current.pop(); shards.push(current); current = [record]; }
  }
  if (current.length) shards.push(current);
  return shards;
}

/** Load the sibling manifests copied into the repo (docs/sibling-manifests/*.json). */
export function loadSiblingManifests(dir) {
  return listFiles(dir, '.json').map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')));
}

/** The exact tokens a search can land on for an entry: ids, codes, paths, commands. */
function exactTokens(entry) {
  const slug = slugOf(entry.id);
  if (entry.kind === 'operation') return [slug, `${entry.method} ${entry.path}`, entry.path];
  if (entry.kind === 'cli') return [slug, `${entry._cli || 'dba'} ${slug}`];
  if (['error', 'tool', 'price'].includes(entry.kind)) return [slug];
  return [];
}

const trim = (text, length) => (text.length > length ? `${text.slice(0, length)}…` : text);

/**
 * Build a site's docs in memory.
 * @param {object} config see docs/docs-kit.md in the DBA repo
 * @returns {{ files: Map<string, string>, manifest: object, entries: object[], problems: string[] }}
 */
export function buildSite(config) {
  const root = config.root;
  const outDir = config.outDir;
  const files = new Map();
  const problems = [];
  const concepts = config.conceptsDir ? loadConcepts(join(root, config.conceptsDir), config.site) : [];
  const { entries: guides, pages } = config.pagesDir ? loadHtmlPages(join(root, config.pagesDir), config.pageUrl, config.site) : { entries: [], pages: [] };
  const examples = config.examplesDir ? exampleEntries(join(root, config.examplesDir), config) : [];
  const entries = [...(config.entries || []), ...concepts, ...guides, ...examples];
  addReverseLinks(entries);
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const siblings = createResolver(config.siblingManifests || []);
  const resolve = id => byId.get(id) || siblings.get(id);
  const url = id => {
    const local = byId.get(id);
    if (local) return local.url;
    return siblings.url(id, config.origin);
  };
  const context = { resolve, url, tryIt: config.tryIt, errorsFor: config.errorsFor, specUrl: config.specUrl, sourceUrl: config.sourceUrl, rewriteHref: config.rewriteHref };
  const layout = (path, page) => config.layout({ ...page, path });

  // API reference and list pages: render each section, then pack a group's sections into pages
  // under the size limit, and point each entry at the page it landed on.
  const referenceIndex = [];
  const packed = (name, meta, sections, anchorOf, tocOf) => {
    const packs = []; let current = []; let bytes = 0;
    for (const section of sections) {
      const size = Buffer.byteLength(section.html) + 200;
      if (current.length && bytes + size > SHARD_BYTES - 8 * 1024) { packs.push(current); current = []; bytes = 0; }
      current.push(section); bytes += size;
    }
    if (current.length) packs.push(current);
    const pageName = index => (index === 0 ? name : `${name}-${index + 1}`);
    packs.forEach((pack, index) => {
      for (const { entry } of pack) entry.url = `/docs/api/${pageName(index)}.html#${anchorOf(entry)}`;
      const title = packs.length > 1 ? `${meta.title} (${index + 1} of ${packs.length})` : meta.title;
      const others = packs.length > 1 ? `<p>Parts: ${packs.map((_, i) => (i === index ? `<strong>${i + 1}</strong>` : `<a href="${pageName(i)}.html">${i + 1}</a>`)).join(' ')}</p>\n` : '';
      files.set(`${outDir}/api/${pageName(index)}.html`, layout(`/docs/api/${pageName(index)}.html`, { title: `${title} — API reference`, description: meta.summary, body: `<h1>${escapeHtml(title)}</h1>\n<p class="lead">${escapeHtml(meta.summary)}</p>\n${others}${tocOf(pack.map(section => section.entry))}\n${pack.map(section => section.html).join('\n')}`, kind: 'reference' }));
      referenceIndex.push({ name: pageName(index), title, summary: meta.summary, count: pack.length });
    });
  };
  const groups = new Map();
  for (const entry of entries.filter(entry => entry.kind === 'operation' && entry._render)) {
    if (!groups.has(entry._render.group)) groups.set(entry._render.group, []);
    groups.get(entry._render.group).push({ entry, html: renderOperation(config.openapi, entry, context) });
  }
  const opToc = list => `<nav class="docs-toc" aria-label="Operations"><ul>${list.map(entry => `<li><a href="#${escapeHtml(entry._render.op.operationId)}"><code>${escapeHtml(entry.title)}</code></a></li>`).join('')}</ul></nav>`;
  for (const [group, sections] of groups) packed(group, config.referenceGroups?.[group] || { title: group, summary: `Operations under ${group}.` }, sections, entry => entry._render.op.operationId, opToc);
  for (const [kind, [name, title, summary]] of Object.entries(LIST_PAGES)) {
    const list = entries.filter(entry => entry.kind === kind && entry.url.startsWith(`/docs/api/${name}.html`));
    if (list.length) packed(name, { title, summary }, list.map(entry => ({ entry, html: listSection(entry, context) })), entry => slugOf(entry.id), listToc);
  }
  if (referenceIndex.length) {
    referenceIndex.sort((a, b) => a.title.localeCompare(b.title));
    files.set(`${outDir}/api/index.html`, layout('/docs/api/index.html', { title: 'API reference', description: 'Every operation, error code, price, MCP tool and CLI command, generated from the source.', body: `<h1>API reference</h1>\n<p class="lead">Generated from the route table, the OpenAPI document, the prices and the tool catalog, so it cannot list something that does not exist.</p>\n<ul class="docs-cards">${referenceIndex.map(page => `<li><a href="${page.name}.html">${escapeHtml(page.title)}</a> <span class="muted">(${page.count})</span><br>${escapeHtml(page.summary)}</li>`).join('')}</ul>`, kind: 'reference' }));
  }

  // Concept pages.
  const conceptSections = new Map();
  for (const entry of concepts) {
    const page = conceptPage(entry, context);
    conceptSections.set(entry.id, page.headings);
    files.set(`${outDir}/concepts/${slugOf(entry.id)}.html`, layout(entry.url, { title: entry.title, description: entry.summary, body: `<h1>${escapeHtml(entry.title)}</h1>\n${page.body}`, kind: 'concept', id: entry.id }));
  }
  if (concepts.length) {
    const sorted = [...concepts].sort((a, b) => a.title.localeCompare(b.title));
    files.set(`${outDir}/concepts/index.html`, layout('/docs/concepts/index.html', { title: 'Concepts', description: 'Each idea, explained once.', body: `<h1>Concepts</h1>\n<p class="lead">Each idea, explained once, with its rules, limits and the examples that use it.</p>\n<ul class="docs-cards">${sorted.map(entry => `<li><a href="${escapeHtml(entry.url.split('/').pop())}">${escapeHtml(entry.title)}</a><br>${escapeHtml(entry.summary)}</li>`).join('')}</ul>`, kind: 'concept' }));
  }

  // Example pages.
  for (const entry of examples) {
    const slug = slugOf(entry.id);
    files.set(`${outDir}/examples/${slug}.html`, layout(entry.url, { title: entry.title, description: entry.summary, body: examplePage(entry, context), kind: 'example', id: entry.id }));
    files.set(`${outDir}/examples/${slug}.json`, `${JSON.stringify(exampleBundle(entry))}\n`);
  }
  if (examples.length) files.set(`${outDir}/examples/index.html`, layout('/docs/examples/index.html', { title: 'Examples', description: 'Runnable examples.', body: `<h1>Examples</h1>\n<p class="lead">Every example runs in CI before it is published. Read what it does, preview it from its recorded run, or run it on production with your own account: each billable call is priced first and waits for your confirmation.</p>\n<ul class="docs-cards">${examples.map(entry => `<li><a href="${escapeHtml(entry.url.split('/').pop())}">${escapeHtml(entry.title)}</a>${entry.status === 'not_live' ? ' <span class="muted">(not live)</span>' : ''}<br>${escapeHtml(entry.summary)}</li>`).join('')}</ul>`, kind: 'example' }));

  // Manifest (sharded by kind, then by size).
  const published = entries.map(publicEntry).sort((a, b) => a.id.localeCompare(b.id));
  const head = { format: FORMAT, site: config.site, origin: config.origin, generated_by: `docs-kit ${KIT_VERSION}` };
  const whole = { ...head, entries: published };
  problems.push(...manifestProblems(whole));
  if (Buffer.byteLength(JSON.stringify(whole)) <= SHARD_BYTES) files.set(`${outDir}/manifest.json`, `${JSON.stringify(whole)}\n`);
  else {
    const shardPaths = [];
    const byKind = new Map();
    for (const entry of published) { if (!byKind.has(entry.kind)) byKind.set(entry.kind, []); byKind.get(entry.kind).push(entry); }
    for (const [kind, list] of byKind) {
      const parts = shard(list, items => ({ ...head, entries: items }));
      parts.forEach((items, index) => {
        const path = `/docs/manifest-${kind}${parts.length > 1 ? `-${index + 1}` : ''}.json`;
        shardPaths.push(path);
        files.set(`${outDir}/${path.slice('/docs/'.length)}`, `${JSON.stringify({ ...head, entries: items })}\n`);
      });
    }
    files.set(`${outDir}/manifest.json`, `${JSON.stringify({ ...head, shards: shardPaths })}\n`);
  }

  // Search index: one record per entry and per page section.
  const records = [];
  for (const entry of entries) {
    const page = entry._render?.page;
    records.push({
      id: entry.id, site: entry.site, kind: entry.kind, title: entry.title, summary: entry.summary, url: entry.url,
      ...(page ? { headings: page.sections.map(section => section.title), body: trim(page.text, 600) } : entry.kind === 'concept' ? { headings: (conceptSections.get(entry.id) || []).map(h => h.text), body: trim(entry._render.body.replace(/[#`*_>|-]+/g, ' ').replace(/\s+/g, ' '), 600) } : {}),
      ...(exactTokens(entry).length ? { exact: exactTokens(entry) } : {}),
      ...(entry.facets ? { facets: entry.facets } : {}), ...(entry.status !== 'stable' ? { status: entry.status } : {})
    });
    if (page) for (const section of page.sections) records.push({ id: `${entry.id}#${section.id}`, site: entry.site, kind: 'section', title: `${entry.title}: ${section.title}`, summary: trim(section.text, 200), url: `${entry.url}#${section.id}`, body: trim(section.text, 400) });
  }
  const indexHead = { format: INDEX_FORMAT, site: config.site, origin: config.origin, siblings: config.siblingOrigins || [], synonyms: config.synonyms || {} };
  const indexParts = shard(records, items => ({ ...indexHead, records: items }));
  if (indexParts.length === 1) files.set(`${outDir}/search-index.json`, `${JSON.stringify({ ...indexHead, records })}\n`);
  else {
    const shardPaths = indexParts.map((_, index) => `/docs/search-index-${index + 1}.json`);
    indexParts.forEach((items, index) => files.set(`${outDir}/search-index-${index + 1}.json`, `${JSON.stringify({ ...indexHead, records: items })}\n`));
    files.set(`${outDir}/search-index.json`, `${JSON.stringify({ ...indexHead, shards: shardPaths })}\n`);
  }

  // The kit's runtime configuration: sibling origins for search and the runner's origin.
  // The coverage report (DX11): what no example calls and no page uses yet.
  const coverage = coverageReport(entries, { site: config.site, kit: KIT_VERSION, hinted: config.errorHinted });
  files.set(`${outDir}/coverage.json`, `${JSON.stringify(coverage, null, 1)}\n`);
  files.set(`${outDir}/coverage.html`, layout('/docs/coverage.html', { title: 'Docs coverage', description: 'What the docs explain and show so far.', body: coverageBody(coverage, id => { try { return url(id); } catch { return null; } }), kind: 'reference' }));
  // The docs as one plain-text file for agents (DX10), where the site wants it.
  // `index: { path, url }` moves the index of every entry into a file of its own.
  if (config.llmsDocs) {
    const { name, intro, index } = config.llmsDocs;
    files.set(config.llmsDocs.path, llmsDocs({ name, origin: config.origin, entries, intro, indexUrl: index?.url }));
    if (index) files.set(index.path, llmsDocsIndex({ name, origin: config.origin, entries }));
  }
  files.set(`${outDir}/kit-config.json`, `${JSON.stringify({ format: 'dba-docs-kit-config/1', kit: KIT_VERSION, site: config.site, origin: config.origin, siblings: config.siblingOrigins || [], runner: config.runner || null })}\n`);
  problems.push(...checkLinks(entries, pages, resolve, config));
  return { files, manifest: whole, entries, problems };
}

/**
 * Every typed link, page reference and Markdown ID link must resolve through the local manifest
 * or a sibling manifest copy.
 */
export function checkLinks(entries, pages, resolve, config) {
  const problems = [];
  const check = (id, where) => { if (!parseId(id)) problems.push(`${where}: malformed id ${id}`); else if (!resolve(id)) problems.push(`${where}: link to ${id} does not resolve`); };
  for (const entry of entries) {
    for (const [type, ids] of Object.entries(entry.links || {})) if (type !== 'used_by') for (const id of ids) check(id, `${entry.id} links.${type}`);
    if (entry.kind === 'concept') for (const match of entry._render.body.matchAll(/\]\(((?:dba|hashbin|cronly|subetha|x):[a-z]+\/[^)\s]+|vendor:[a-z0-9-]+)\)/g)) check(match[1], `${entry.id} body`);
  }
  for (const page of pages) for (const id of page.refs) check(id, `${config.pagesDir}/${page.file}`);
  return problems;
}

/** The generated directories a build owns: files in them that a build no longer makes are stale. */
export function ownedDirs(config) {
  return ['api', 'concepts', 'examples'].map(dir => `${config.outDir}/${dir}`);
}

/**
 * Compare built files with the repo. Returns problems for drift and stale files.
 * @param {object} config
 * @param {Map<string, string>} files
 * @returns {string[]}
 */
export function driftProblems(config, files) {
  const problems = [];
  for (const [path, content] of files) {
    const absolute = join(config.root, path);
    if (!existsSync(absolute)) problems.push(`${path} is missing (run the docs build)`);
    else if (readFileSync(absolute, 'utf8') !== content) problems.push(`${path} is out of date (run the docs build)`);
  }
  for (const dir of ownedDirs(config)) for (const name of [...listFiles(join(config.root, dir), '.html'), ...listFiles(join(config.root, dir), '.json')]) {
    const path = `${dir}/${name}`;
    if (!files.has(path)) problems.push(`${path} is no longer generated; delete it`);
  }
  for (const name of listFiles(join(config.root, config.outDir), '.json')) {
    const path = `${config.outDir}/${name}`;
    if (/^(manifest|search-index)(-.+)?\.json$|^(kit-config|coverage)\.json$/.test(name) && !files.has(path)) problems.push(`${path} is no longer generated; delete it`);
  }
  return problems;
}

/** Relative path helper for messages. */
export const rel = (root, path) => relative(root, path);
export { slugify };

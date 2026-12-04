import { describe, it, expect } from 'vitest';
import { parseId, makeId, publisherOf, slugify, slugOf } from './ids.js';
import { parseYaml, splitFrontMatter } from './front-matter.js';
import { renderMarkdown, renderInline } from './markdown.js';
import { addReverseLinks, createResolver, entryProblems } from './manifest.js';
import { prepare, search, expandQuery, facetCounts } from './search.js';
import { highlight } from './highlight.js';
import { escapeHtml, safeHref } from './escape.js';

describe('ids', () => {
  it('parses every kind and refuses malformed ones', () => {
    expect(parseId('dba:op/get_api_v1_whoami')).toEqual({ site: 'dba', kind: 'operation', slug: 'get_api_v1_whoami' });
    expect(parseId('x:example/three-sites')).toEqual({ site: 'x', kind: 'example', slug: 'three-sites' });
    expect(parseId('vendor:github')).toEqual({ site: 'vendor', kind: 'vendor', slug: 'github' });
    for (const bad of ['x:concept/a', 'dba:widget/a', 'dba:op/', 'other:op/a', 'vendor:GitHub', 'dba:op/-a', 42]) expect(parseId(bad), String(bad)).toBeNull();
    expect(makeId('hashbin', 'operation', 'uploadContent')).toBe('hashbin:op/uploadContent');
    expect(() => makeId('dba', 'concept', 'a b')).toThrow();
  });
  it('knows who publishes an entry', () => {
    expect(publisherOf('x:example/a')).toBe('dba');
    expect(publisherOf('vendor:stripe')).toBe('dba');
    expect(publisherOf('cronly:concept/job')).toBe('cronly');
  });
  it('slugs headings the way the page script does', () => {
    expect(slugify('Low-balance alerts')).toBe('low-balance-alerts');
    expect(slugify('Café & µ$!')).toBe('cafe');
    expect(slugify('***')).toBe('section');
    expect(slugOf('vendor:github')).toBe('github');
  });
});

describe('front matter', () => {
  it('reads the subset', () => {
    const { data, body } = splitFrontMatter('---\ntitle: "A: b"\ncount: 3\nok: true\nlist: [a, "b, c"]\nlinks:\n  uses: [dba:op/x]\n  see_also: []\nitems:\n  - one\n  - two\n---\nBody\n');
    expect(data).toEqual({ title: 'A: b', count: 3, ok: true, list: ['a', 'b, c'], links: { uses: ['dba:op/x'], see_also: [] }, items: ['one', 'two'] });
    expect(body).toBe('Body\n');
  });
  it('refuses what it does not understand', () => {
    expect(() => parseYaml('a:\n    b: c')).toThrow(/indentation/);
    expect(() => parseYaml('just text')).toThrow(/key: value/);
    expect(() => splitFrontMatter('---\na: b\n')).toThrow(/unclosed/);
  });
});

describe('markdown', () => {
  it('escapes everything and never passes raw HTML', () => {
    const { html } = renderMarkdown('# T <b>\n\n<script>alert(1)</script> and `<i>`\n\n[x](javascript:alert(1))');
    expect(html).not.toMatch(/<script|<b>|<i>|javascript:/);
    expect(html).toContain('&lt;script&gt;');
  });
  it('resolves ID links and marks examples', () => {
    const { html, headings } = renderMarkdown('## A\n\nSee [grant](dba:concept/grant).\n\n<!-- example: dba:example/whoami -->\n\n## A', { resolve: () => '/docs/concepts/grant.html' });
    expect(html).toContain('<a href="/docs/concepts/grant.html" data-ref="dba:concept/grant">grant</a>');
    expect(html).toContain('<div data-example="dba:example/whoami"></div>');
    expect(headings.map(h => h.id)).toEqual(['a', 'a-2']);
  });
  it('renders lists, code, tables and emphasis', () => {
    const { html } = renderMarkdown('- one\n- **two**\n\n```js\nconst a = "<";\n```\n\n| A | B |\n|---|---|\n| 1 | `2` |');
    expect(html).toContain('<ul><li>one</li><li><strong>two</strong></li></ul>');
    expect(html).toContain('<pre data-language="js"><code>const a = &quot;&lt;&quot;;</code></pre>');
    expect(html).toContain('<td><code>2</code></td>');
    expect(renderInline('_a_ *b*')).toBe('<em>a</em> <em>b</em>');
  });
});

describe('manifest helpers', () => {
  it('adds reverse links within a manifest', () => {
    const entries = addReverseLinks([
      { id: 'dba:example/a', links: { uses: ['dba:op/x', 'hashbin:op/y'] } },
      { id: 'dba:guide/g', links: { explains: ['dba:op/x'] } },
      { id: 'dba:op/x' }
    ]);
    expect(entries[2].links.used_by).toEqual(['dba:example/a', 'dba:guide/g']);
  });
  it('resolves across sites', () => {
    const resolver = createResolver([{ origin: 'https://hashbin.org', entries: [{ id: 'hashbin:op/y', url: '/docs/api/content.html#y' }] }]);
    expect(resolver.url('hashbin:op/y', 'https://devicebasedauth.org')).toBe('https://hashbin.org/docs/api/content.html#y');
    expect(resolver.url('hashbin:op/y', 'https://hashbin.org')).toBe('/docs/api/content.html#y');
    expect(resolver.url('hashbin:op/z')).toBeNull();
  });
  it('refuses an entry published by the wrong site', () => {
    expect(entryProblems({ id: 'hashbin:concept/a', kind: 'concept', site: 'hashbin', title: 'A', summary: 'A.', url: '/a', status: 'stable' }, 'dba')).toEqual(['hashbin:concept/a: published by dba, but its id belongs to hashbin']);
  });
});

describe('search', () => {
  const corpus = prepare([
    { id: 'dba:error/agent_not_allowed', site: 'dba', kind: 'error', title: 'agent_not_allowed', summary: 'Agents are refused here.', exact: ['agent_not_allowed'] },
    { id: 'subetha:op/postAsk', site: 'subetha', kind: 'operation', title: 'POST /v1/ask', summary: 'Ask a topic a question.', exact: ['POST /v1/ask', '/v1/ask'], facets: { runnable: true } },
    { id: 'dba:concept/revocation', site: 'dba', kind: 'concept', title: 'Revocation', summary: 'Revoking a credential.', body: 'status list bit revocation webhook' },
    { id: 'dba:concept/token', site: 'dba', kind: 'concept', title: 'Access token', summary: 'Bearer tokens for scripts.', facets: { vendors: ['github'] } }
  ]);
  it('puts exact codes and paths first', () => {
    expect(search(corpus, 'agent_not_allowed')[0].record.id).toBe('dba:error/agent_not_allowed');
    expect(search(corpus, 'post   /v1/ask')[0].record.id).toBe('subetha:op/postAsk');
  });
  it('matches a prefix while typing and uses synonyms', () => {
    expect(search(corpus, 'revoc')[0].record.id).toBe('dba:concept/revocation');
    expect(expandQuery('api key', { 'api key': ['token'] })).toContain('token');
    expect(search(corpus, 'api key', { synonyms: { 'api key': ['token'] } })[0].record.id).toBe('dba:concept/token');
    expect(search(corpus, '   ')).toEqual([]);
  });
  it('counts facets', () => {
    const counts = facetCounts(search(corpus, 'token ask', { limit: 10 }));
    expect(counts.site).toEqual({ dba: 1, subetha: 1 });
    expect(counts.runnable).toEqual({ yes: 1 });
  });
});

describe('highlight and escaping', () => {
  it('escapes code before colouring it', () => {
    const html = highlight('const a = "<img src=x onerror=alert(1)>"; // <b>', 'javascript');
    expect(html).not.toMatch(/<img|<b>/);
    expect(html).toContain('<span class="tok-k">const</span>');
    expect(highlight('<x>', 'cobol')).toBe('&lt;x&gt;');
  });
  it('allows only safe hrefs', () => {
    expect(safeHref('javascript:alert(1)')).toBe('#');
    expect(safeHref('//evil.example')).toBe('#');
    expect(safeHref('/docs/')).toBe('/docs/');
    expect(safeHref('https://hashbin.org/x')).toBe('https://hashbin.org/x');
    expect(escapeHtml(`<"'&>`)).toBe('&lt;&quot;&#39;&amp;&gt;');
  });
});

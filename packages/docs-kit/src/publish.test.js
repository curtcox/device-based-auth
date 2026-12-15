import { describe, it, expect } from 'vitest';
import { shard, manifestFiles, searchIndexFiles, entryRecords, readHtmlPage, firstSentence, publicEntry, SHARD_BYTES } from './publish.js';
import { manifestProblems } from './manifest.js';

const entry = (n, kind = 'concept') => ({ id: `hashbin:${kind === 'operation' ? 'op' : kind}/e${n}`, kind, site: 'hashbin', title: `E${n}`, summary: 'x'.repeat(250), url: `/docs/e${n}.html`, status: 'stable', links: {}, ...(kind === 'operation' ? { method: 'GET', path: `/api/e${n}`, access: 'public', billable: null } : {}), _render: { secret: true } });

describe('publish', () => {
  it('writes one manifest when small, without build-only fields, sorted by id', () => {
    const { files, problems } = manifestFiles({ site: 'hashbin', origin: 'https://hashbin.org', generatedBy: 'docs-kit test' }, [entry(2), entry(1)]);
    expect(problems).toEqual([]);
    expect([...files.keys()]).toEqual(['manifest.json']);
    const manifest = JSON.parse(files.get('manifest.json'));
    expect(manifest.entries.map(e => e.id)).toEqual(['hashbin:concept/e1', 'hashbin:concept/e2']);
    expect(manifest.entries[0]._render).toBeUndefined();
  });
  it('shards a large manifest by kind, then by size, every shard valid and under the limit', () => {
    const entries = [...Array.from({ length: 300 }, (_, n) => entry(n)), entry(1, 'operation')];
    const { files } = manifestFiles({ site: 'hashbin', origin: 'https://hashbin.org', generatedBy: 'docs-kit test' }, entries);
    const head = JSON.parse(files.get('manifest.json'));
    expect(head.shards).toContain('/docs/manifest-operation.json');
    expect(head.shards.filter(path => path.startsWith('/docs/manifest-concept-')).length).toBeGreaterThan(1);
    expect(manifestProblems(head)).toEqual([]);
    for (const path of head.shards) {
      const content = files.get(path.slice('/docs/'.length));
      expect(new TextEncoder().encode(content).length).toBeLessThanOrEqual(SHARD_BYTES + 1);
      expect(manifestProblems(JSON.parse(content))).toEqual([]);
    }
  });
  it('builds search records with exact tokens and page sections, and shards the index', () => {
    const page = readHtmlPage('<title>Aliases — HashBin</title><meta name="description" content="Names &amp; ids"><main><h2>Create</h2><p>POST it</p><h2>Create</h2><a data-ref="hashbin:concept/alias">a</a></main>', 'a.html');
    expect(page).toMatchObject({ title: 'Aliases', description: 'Names & ids', refs: ['hashbin:concept/alias'] });
    expect(page.sections.map(s => s.id)).toEqual(['create', 'create-2']);
    const records = entryRecords({ ...entry(1), kind: 'guide', id: 'hashbin:guide/aliases' }, { page });
    expect(records.map(r => r.kind)).toEqual(['guide', 'section', 'section']);
    expect(records[1].url).toBe('/docs/e1.html#create');
    expect(entryRecords(entry(3, 'operation'))[0].exact).toEqual(['e3', 'GET /api/e3', '/api/e3']);
    const small = searchIndexFiles({ site: 'hashbin', origin: 'https://hashbin.org' }, records);
    expect(JSON.parse(small.get('search-index.json'))).toMatchObject({ format: 'dba-docs-search/1', siblings: [], records: { length: 3 } });
    const many = searchIndexFiles({ site: 'hashbin', origin: 'https://hashbin.org' }, Array.from({ length: 400 }, (_, n) => entryRecords(entry(n))[0]));
    expect(JSON.parse(many.get('search-index.json')).shards[0]).toBe('/docs/search-index-1.json');
    expect(shard([1, 2, 3], items => items, 1)).toEqual([[1], [2], [3]]);
  });
  it('keeps helpers stable', () => {
    expect(firstSentence('One. Two.')).toBe('One.');
    expect(publicEntry({ a: 1, _b: 2 })).toEqual({ a: 1 });
  });
});

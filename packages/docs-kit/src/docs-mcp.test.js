import { describe, it, expect } from 'vitest';
import { createDocsMcp, docsSearchTool, DocsMcpError } from './docs-mcp.js';

const head = { format: 'dba-docs/1', site: 'cronly', origin: 'https://cronly.org' };
const files = {
  '/docs/search-index.json': { ...head, shards: ['/docs/search-index-1.json'], synonyms: {} },
  '/docs/search-index-1.json': { ...head, records: [
    { id: 'cronly:error/job_not_found', kind: 'error', title: 'job_not_found', summary: 'No job with that name.', url: '/docs/api/errors.html#job_not_found', text: 'job not found' },
    { id: 'cronly:concept/job', kind: 'concept', title: 'Job', summary: 'A scheduled call.', url: '/docs/concepts/job.html', text: 'job schedule cron' }
  ] },
  '/docs/manifest.json': { ...head, entries: [{ id: 'cronly:example/first-job', kind: 'example', title: 'First job', summary: 'Make a job.', url: '/docs/examples/first-job.html' }] },
  '/docs/examples/first-job.json': { id: 'cronly:example/first-job', title: 'First job', summary: 'Make a job.', uses: ['cronly:op/post_api_jobs'], cost: 900, grants: [{ actions: ['cronly:jobs:write'] }], steps: [{ name: '01-save.http', language: 'http', source: 'POST /api/jobs\n' }] }
};
const docs = (extra = {}) => createDocsMcp({ siteName: 'cronly.org', load: async path => { if (!files[path]) throw new Error('404'); return files[path]; }, ...extra });

describe('docs-mcp (DX10 for any site)', () => {
  it('describes docs_search for the site', () => {
    expect(docsSearchTool('cronly.org')).toMatchObject({ name: 'docs_search', inputSchema: { required: ['query'] } });
    expect(docsSearchTool('cronly.org').description).toMatch(/cronly\.org/);
  });
  it('searches with absolute links, and narrows by kind', async () => {
    const answer = await docs().search({ query: 'job_not_found' });
    expect(answer.results[0]).toEqual({ id: 'cronly:error/job_not_found', kind: 'error', title: 'job_not_found', summary: 'No job with that name.', url: 'https://cronly.org/docs/api/errors.html#job_not_found' });
    expect((await docs().search({ query: 'job', kind: 'concept' })).results.map(r => r.id)).toEqual(['cronly:concept/job']);
  });
  it('refuses bad arguments and reports missing files as unavailable', async () => {
    await expect(docs().search({ query: '' })).rejects.toMatchObject({ code: 'invalid_arguments', status: 400 });
    await expect(createDocsMcp({ siteName: 'x', load: async () => { throw new Error('gone'); } }).search({ query: 'a' })).rejects.toBeInstanceOf(DocsMcpError);
    await expect(createDocsMcp({ siteName: 'x', load: async () => { throw new Error('gone'); } }).search({ query: 'a' })).rejects.toMatchObject({ code: 'docs_unavailable', status: 503 });
  });
  it('reads the index once per cache key', async () => {
    let reads = 0; let key = 'a';
    const counted = docs({ load: async path => { reads += 1; return files[path]; }, cacheKey: () => key });
    await counted.search({ query: 'job' }); await counted.search({ query: 'cron' });
    expect(reads).toBe(2);
    key = 'b'; await counted.search({ query: 'job' });
    expect(reads).toBe(4);
  });
  it('lists examples as prompts and gives one with its steps and cost', async () => {
    expect(await docs().listPrompts()).toEqual([{ name: 'example_first_job', title: 'First job', description: 'Docs example cronly:example/first-job: Make a job.' }]);
    const prompt = await docs().getPrompt('example_first_job');
    const text = prompt.messages[0].content.text;
    expect(text).toMatch(/cronly\.org docs example "First job"/);
    expect(text).toMatch(/at most 900 µ\$/);
    expect(text).toMatch(/https:\/\/cronly\.org\/docs\/examples\/first-job\.html/);
    expect(text).toMatch(/runner is not live yet/);
    expect((await docs({ runnerLive: true }).getPrompt('example_first_job')).messages[0].content.text).toMatch(/press Run on production/);
    await expect(docs().getPrompt('example_nope')).rejects.toMatchObject({ code: 'invalid_arguments' });
  });
});

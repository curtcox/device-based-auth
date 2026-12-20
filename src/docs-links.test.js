import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { MCP_TOOLS } from './api/mcp.js';

// What DBA can do is findable from the places people look first (^audience-setup-docs).
const read = path => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('finding what DBA can do', () => {
  it('the docs home names every MCP tool', () => {
    const section = read('frontend/docs/index.html').match(/<section id="mcp">[\s\S]*?<\/section>/)[0];
    expect(MCP_TOOLS.map(tool => tool.name).filter(name => !section.includes(`<code>${name}</code>`))).toEqual([]);
  });

  it('llms.txt links every guide', () => {
    const guides = readdirSync(new URL('../frontend/docs/', import.meta.url)).filter(name => name.endsWith('.html') && !['index.html', 'coverage.html'].includes(name));
    const text = read('frontend/llms.txt');
    expect(guides.filter(name => !text.includes(`/docs/${name}`))).toEqual([]);
  });

  it('the guide to registering a site is linked from every place people looked', () => {
    for (const path of ['frontend/docs/index.html', 'frontend/docs/staging.html', 'frontend/llms.txt', 'frontend/js/dashboard-api-access.js', 'packages/cli/README.md', 'docs/concepts/audience.md']) expect(read(path), path).toContain('/docs/site-setup.html');
  });
});

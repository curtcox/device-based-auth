import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { listedTool, validateToolCatalog, TOOL_CATALOG_FORMAT } from './tool-catalog.js';
import { toolCatalog, MCP_TOOLS } from '../api/mcp.js';
import { API_ROUTES } from '../index.js';
import { testEnv, call } from '../../test-utils/env.js';

// task B17 VX8: every site's tool catalog (spec/tools/), DBA's own generated from MCP_TOOLS.

const files = readdirSync('spec/tools').filter(f => f.endsWith('.json'));

describe('tool catalogs', () => {
  it('DBA\'s own matches the checked-in copy (npm run docs:generate)', () => {
    expect(JSON.parse(readFileSync('spec/tools/devicebasedauth.org.json', 'utf8'))).toEqual(toolCatalog(API_ROUTES));
  });
  for (const file of files) it(`${file} is a valid ${TOOL_CATALOG_FORMAT} catalog for its site`, () => {
    const catalog = JSON.parse(readFileSync(`spec/tools/${file}`, 'utf8'));
    expect(validateToolCatalog(catalog)).toEqual([]);
    expect(file).toBe(`${catalog.site}.json`);
  });
  it('refuses missing hints, read-only destructive tools and duplicates', () => {
    const tool = { name: 'a_b', title: 'A', description: 'Does a thing.', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }, securitySchemes: [{ type: 'oauth2' }], third_party_content: [] };
    const base = { format: TOOL_CATALOG_FORMAT, site: 'x.org', mcp_url: 'https://x.org/mcp' };
    expect(validateToolCatalog({ ...base, tools: [tool] })).toEqual([]);
    expect(validateToolCatalog({ ...base, tools: [{ ...tool, annotations: { readOnlyHint: true } }] }).join()).toMatch(/destructiveHint must be set/);
    expect(validateToolCatalog({ ...base, tools: [{ ...tool, annotations: { ...tool.annotations, destructiveHint: true } }] }).join()).toMatch(/cannot be destructive/);
    expect(validateToolCatalog({ ...base, tools: [{ ...tool, outputSchema: { type: 'object' } }] })).toEqual([]);
    expect(validateToolCatalog({ ...base, tools: [{ ...tool, outputSchema: { type: 'array' } }] }).join()).toMatch(/outputSchema must be an object schema/);
    expect(validateToolCatalog({ ...base, tools: [tool, tool] }).join()).toMatch(/duplicate/);
    expect(validateToolCatalog({ ...base, tools: [tool], removed: [{ name: 'a_b', removed_at: '2026-12-01' }] }).join()).toMatch(/still listed/);
  });
  it('lists a tool with its output schema only when it has one', () => {
    const tool = { name: 'a_b', title: 'A', description: 'Does a thing.', inputSchema: { type: 'object' }, annotations: {} };
    expect(listedTool({ ...tool, outputSchema: { type: 'object' } }).outputSchema).toEqual({ type: 'object' });
    expect(listedTool(tool)).not.toHaveProperty('outputSchema');
  });
  it('tools/list serves the annotations', async () => {
    const env = await testEnv();
    const listed = await call(env, 'POST', '/mcp', { auth: 'alice', body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } });
    const revoke = listed.body.result.tools.find(t => t.name === 'revoke_credential');
    expect(revoke.annotations).toMatchObject({ title: 'Revoke credential', readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false });
    expect(listed.body.result.tools).toHaveLength(MCP_TOOLS.length);
  });
});

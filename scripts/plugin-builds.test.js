import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { buildPlugins, readPluginSource, parseSkill, PLUGIN_DIST, GATEWAY_URL, SITE_SERVERS } from './plugin-builds.mjs';
import { GATEWAY_SITE_TOOLS, COMPOSITE_TOOLS } from '../src/services/gateway.js';
import { API_ROUTES } from '../src/index.js';

// STATUS B17 VX8: the plugin's four builds (Claude, ChatGPT/Codex, Microsoft 365, Antigravity and
// Gemini CLI) come from one source and must not drift from it.

const source = readPluginSource();
const built = buildPlugins(source);
const files = dir => readdirSync(dir).flatMap(name => statSync(`${dir}/${name}`).isDirectory() ? files(`${dir}/${name}`) : [`${dir}/${name}`]);
const jsonOf = path => JSON.parse(built[path]);

describe('plugin builds', () => {
  it('match packages/plugin/dist (npm run docs:generate)', () => {
    const onDisk = files(PLUGIN_DIST).map(f => f.slice(PLUGIN_DIST.length + 1)).sort();
    expect(onDisk).toEqual(Object.keys(built).sort());
    for (const path of onDisk) expect(readFileSync(`${PLUGIN_DIST}/${path}`).equals(Buffer.from(built[path])), path).toBe(true);
  });

  it('every skill is named for its directory, described, and names only tools that exist', () => {
    const tools = new Set([...GATEWAY_SITE_TOOLS, ...COMPOSITE_TOOLS].map(t => t.name));
    expect(source.skills.length).toBeGreaterThanOrEqual(5);
    for (const { dir, text } of source.skills) {
      const skill = parseSkill(text);
      expect(skill.name, dir).toBe(dir);
      expect(skill.name).toMatch(/^[a-z0-9-]{1,64}$/);
      expect(skill.description.length, dir).toBeGreaterThan(20);
      expect(skill.description.length, dir).toBeLessThanOrEqual(1024);
      for (const [, name] of text.matchAll(/`((?:hashbin|cronly|subetha)_[a-z_]+|explain_setup)`/g)) expect(tools.has(name), `${dir}: ${name}`).toBe(true);
    }
  });

  it('are hook-free and point at the real servers', () => {
    expect(Object.keys(built).some(p => /(^|\/)hooks(\/|\.json$)/.test(p))).toBe(false);
    for (const path of Object.keys(built).filter(p => p.endsWith('.json'))) expect(jsonOf(path).hooks, path).toBeUndefined();
    expect(API_ROUTES.some(r => r.method === 'POST' && r.path === '/mcp/all')).toBe(true);
    const claude = jsonOf('claude/.mcp.json').mcpServers;
    expect(claude.devicebasedauth).toEqual({ type: 'http', url: GATEWAY_URL });
    expect(Object.values(SITE_SERVERS)).toEqual(['https://devicebasedauth.org/mcp', 'https://hashbin.org/mcp', 'https://cronly.org/mcp', 'https://subetha.us/mcp']);
    for (const [ns, url] of Object.entries(SITE_SERVERS)) expect(claude[ns]).toEqual({ type: 'http', url });
    // ChatGPT and Codex take one remote server per plugin: only the gateway.
    expect(jsonOf('openai/mcp.json')).toEqual({ mcpServers: { devicebasedauth: { type: 'streamable-http', url: GATEWAY_URL } } });
    expect(jsonOf('google/mcp_config.json').mcpServers.devicebasedauth.serverUrl).toBe(GATEWAY_URL);
    expect(jsonOf('google/gemini-extension.json').mcpServers.devicebasedauth.httpUrl).toBe(GATEWAY_URL);
    expect(jsonOf('microsoft/ai-plugin.json').runtimes[0].spec.url).toBe(GATEWAY_URL);
  });

  it('give Microsoft 365 a valid-looking package: icon sizes, short fields, instructions within limits', () => {
    const size = buffer => [buffer.readUInt32BE(16), buffer.readUInt32BE(20)];
    expect(size(built['microsoft/color.png'])).toEqual([192, 192]);
    expect(size(built['microsoft/outline.png'])).toEqual([32, 32]);
    const manifest = jsonOf('microsoft/manifest.json');
    expect(manifest.name.short.length).toBeLessThanOrEqual(30);
    expect(manifest.description.short.length).toBeLessThanOrEqual(80);
    expect(manifest.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(jsonOf('microsoft/declarativeAgent.json').instructions.length).toBeLessThanOrEqual(8000);
    for (const { dir } of source.skills) expect(built[`google/commands/dba/${dir}.toml`]).toMatch(/^description = ".+"\nprompt = ".+\{\{args\}\}"\n$/);
  });
});

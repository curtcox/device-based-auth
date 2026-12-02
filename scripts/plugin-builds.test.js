import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { buildPlugins, readPluginSource, parseSkill, PLUGIN_DIST, GATEWAY_URL, POWER_PLATFORM_SERVERS, microsoftAgentSkills } from './plugin-builds.mjs';
import { clientPreset, presetAllows } from '../src/auth/client-presets.js';
import { CONNECTOR_SITES } from '../src/services/connectors.js';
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
    // Every build lists only the gateway, so no tool is offered twice.
    expect(jsonOf('claude/.mcp.json')).toEqual({ mcpServers: { devicebasedauth: { type: 'http', url: GATEWAY_URL } } });
    expect(jsonOf('openai/mcp.json')).toEqual({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { devicebasedauth: { type: 'streamable-http', url: GATEWAY_URL } } });
    expect(jsonOf('google/mcp_config.json').mcpServers.devicebasedauth.serverUrl).toBe(GATEWAY_URL);
    expect(jsonOf('google/gemini-extension.json').mcpServers.devicebasedauth.httpUrl).toBe(GATEWAY_URL);
    expect(jsonOf('microsoft/ai-plugin.json').runtimes[0].spec.url).toBe(GATEWAY_URL);
    const mcpb = jsonOf('mcpb/manifest.json');
    expect(mcpb.manifest_version).toBe('0.3');
    expect(mcpb.server).toMatchObject({ type: 'node', entry_point: 'server/index.mjs' });
    expect(built['mcpb/server/index.mjs']).toContain("'mcp', '--site', site");
    expect(built['mcpb/icon.png']).toBeInstanceOf(Buffer);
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

  it('give Power Platform one MCP connector per server, signing in through DBA (MS §13.2)', () => {
    const accepted = [GATEWAY_URL, 'https://devicebasedauth.org/mcp', ...CONNECTOR_SITES.map(s => s.resources[0])];
    expect(POWER_PLATFORM_SERVERS.map(s => s.url).sort()).toEqual(accepted.sort());
    for (const server of POWER_PLATFORM_SERVERS) {
      const api = jsonOf(`power-platform/${server.key}/apiDefinition.swagger.json`);
      const url = new URL(server.url);
      expect(api.swagger).toBe('2.0');
      expect(`https://${api.host}${Object.keys(api.paths)[0]}`).toBe(server.url);
      expect(api.info.title.length).toBeLessThanOrEqual(30);
      const op = api.paths[url.pathname].post;
      expect(op['x-ms-agentic-protocol']).toBe('mcp-streamable-1.0');
      expect(api.securityDefinitions.oauth2).toMatchObject({ flow: 'accessCode', authorizationUrl: 'https://devicebasedauth.org/oauth/authorize', tokenUrl: 'https://devicebasedauth.org/oauth/token' });
      const settings = jsonOf(`power-platform/${server.key}/apiProperties.json`).properties.connectionParameters.token.oAuthSettings;
      expect(settings.identityProvider).toBe('oauth2');
      // The redirect Power Platform shows (…/redirect/<connector id>) is one the preset accepts.
      expect(presetAllows(clientPreset('power-platform'), `${settings.redirectUrl}/shared-dba-${server.key}-5f2e`)).toBe(true);
    }
  });

  it('packages the shared skills in the declarative agent that owns the MCP action', () => {
    const agent = jsonOf('microsoft/declarativeAgent.json');
    expect(agent.version).toBe('v1.9');
    expect(agent.agent_skills).toEqual(source.skills.map(({ dir }) => ({ folder: `skills/${dir}` })));
    for (const { dir, text } of source.skills) expect(built[`microsoft/skills/${dir}/SKILL.md`]).toBe(text);
    // Plugin-level agentSkills expose skills in Copilot Chat, outside this agent's MCP action.
    expect(jsonOf('microsoft/manifest.json')).not.toHaveProperty('agentSkills');
  });

  it('refuses a Microsoft build whose skills exceed host limits or escape their package', () => {
    const skill = { dir: 'example', body: 'Read the connected tools.' };
    expect(() => microsoftAgentSkills(Array(9).fill(skill))).toThrow('at most 8 skills');
    expect(() => microsoftAgentSkills([{ ...skill, body: 'x'.repeat(20_000) }])).toThrow('under 20,000 characters');
    for (const dir of ['../outside', '/absolute', 'two/nested', 'with--gap']) {
      expect(() => microsoftAgentSkills([{ ...skill, dir }])).toThrow('Invalid Microsoft skill directory');
    }
  });
});

// The four builds of the devicebasedauth plugin (STATUS B17 VX8; todo/anthropic_integration.md
// §7.1, todo/openai_integration.md §7.2, todo/microsoft_integration.md §10.1,
// todo/google_integration.md §11.1) from one source in packages/plugin/: plugin.json and
// skills/<name>/SKILL.md. All hook-free. scripts/build-plugins.mjs writes them to
// packages/plugin/dist/; scripts/plugin-builds.test.js fails when they drift or the source breaks
// a rule.
import { deflateSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { FIRST_PARTY } from '../src/services/first-party.js';
import { siteDiscovery } from '../src/services/site-discovery.js';

const ORIGIN = 'https://devicebasedauth.org';
export const GATEWAY_URL = `${ORIGIN}/mcp/all`;
/** Every MCP server the Claude build lists: the gateway, then each site's own. */
export const SITE_SERVERS = Object.freeze(Object.fromEntries(FIRST_PARTY.map(s => [s.namespace, siteDiscovery(s).mcp_url])));

/** Parse a SKILL.md: { name, description, body } from its YAML front matter (two keys, one line each). */
export function parseSkill(text) {
  const match = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error('SKILL.md must start with --- front matter ---');
  const meta = Object.fromEntries(match[1].split('\n').map(line => { const i = line.indexOf(':'); return [line.slice(0, i).trim(), line.slice(i + 1).trim()]; }));
  return { name: meta.name, description: meta.description, body: match[2] };
}

const json = value => `${JSON.stringify(value, null, 2)}\n`;
const tomlString = value => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/**
 * All build outputs as { 'claude/.mcp.json': text, 'microsoft/color.png': Buffer, … }.
 * `source`: { plugin (parsed plugin.json), skills: [{ dir, text }] }.
 */
export function buildPlugins({ plugin, skills: files }) {
  const skills = files.map(f => ({ dir: f.dir, text: f.text, ...parseSkill(f.text) }));
  const out = {};
  const skillFiles = prefix => { for (const s of skills) out[`${prefix}/skills/${s.dir}/SKILL.md`] = s.text; };
  const { name, version, description, author, homepage, repository, license, keywords } = plugin;

  // Claude (Claude Code, Cowork, claude.ai): the gateway and each site's own server, OAuth via DBA.
  out['claude/.claude-plugin/plugin.json'] = json({ name, version, description, author, homepage, repository, license, keywords });
  out['claude/.mcp.json'] = json({ mcpServers: { [name]: { type: 'http', url: GATEWAY_URL }, ...Object.fromEntries(Object.entries(SITE_SERVERS).map(([ns, url]) => [ns, { type: 'http', url }])) } });
  skillFiles('claude');

  // ChatGPT and Codex: one remote server per plugin, so only the gateway.
  out['openai/plugin.json'] = json({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name, version, description, author, homepage, repository, license, keywords, skills: './skills', mcpServers: './mcp.json',
    extensions: { 'com.openai': { display_name: plugin.title, privacy_policy_url: plugin.privacy_url, terms_of_service_url: plugin.terms_url, support_url: plugin.support_url } } });
  out['openai/mcp.json'] = json({ mcpServers: { [name]: { type: 'streamable-http', url: GATEWAY_URL } } });
  skillFiles('openai');

  // Microsoft 365: an app package with a declarative agent whose action is the gateway.
  const ms = plugin.microsoft;
  out['microsoft/manifest.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/teams/v1.30/MicrosoftTeams.schema.json', manifestVersion: '1.30', version, id: ms.app_id,
    developer: { name: author.name, websiteUrl: author.url, privacyUrl: plugin.privacy_url, termsOfUseUrl: plugin.terms_url },
    name: { short: plugin.title.slice(0, 30), full: plugin.title }, description: { short: description.slice(0, 77).replace(/\s+\S*$/, '') + '…', full: description },
    icons: { color: 'color.png', outline: 'outline.png' }, accentColor: ms.accent_color,
    copilotAgents: { declarativeAgents: [{ id: name, file: 'declarativeAgent.json' }] }, validDomains: ['devicebasedauth.org']
  });
  out['microsoft/declarativeAgent.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.6/schema.json', version: 'v1.6', name: plugin.title, description,
    instructions: agentInstructions(skills), actions: [{ id: 'gateway', file: 'ai-plugin.json' }],
    conversation_starters: [{ title: 'What can you do?', text: 'What can this connection do on hashbin, cronly and subetha?' }, { title: 'Balances', text: 'What are my balances?' }, { title: 'Upcoming runs', text: 'Which cronly jobs run next, and what will they cost?' }]
  });
  out['microsoft/ai-plugin.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json', schema_version: 'v2.4', name_for_human: plugin.title, namespace: name,
    description_for_human: description, logo_url: `${ORIGIN}/favicon.svg`, legal_info_url: plugin.terms_url, privacy_policy_url: plugin.privacy_url,
    runtimes: [{ type: 'RemoteMCPServer', auth: { type: 'OAuthPluginVault', reference_id: ms.oauth_reference_id }, spec: { url: GATEWAY_URL } }]
  });
  out['microsoft/color.png'] = solidPng(192, ms.accent_color, 255);
  out['microsoft/outline.png'] = outlinePng(32);

  // Antigravity (mcp_config.json) and Gemini CLI (gemini-extension.json, GEMINI.md, commands).
  out['google/mcp_config.json'] = json({ mcpServers: { [name]: { serverUrl: GATEWAY_URL } } });
  out['google/gemini-extension.json'] = json({ name, version, description, mcpServers: { [name]: { httpUrl: GATEWAY_URL } }, contextFileName: 'GEMINI.md' });
  out['google/GEMINI.md'] = `# ${plugin.title}\n\n${description}\n\n${skills.map(s => `## Skill: ${s.name}\n\n${s.description}\n\n${s.body.replace(/^# .*\n\n/, '').replace(/^## /gm, '### ')}`).join('\n')}`;
  for (const s of skills) out[`google/commands/dba/${s.dir}.toml`] = `description = ${tomlString(s.description)}\nprompt = ${tomlString(`Follow the "Skill: ${s.name}" section of GEMINI.md for this request: {{args}}`)}\n`;
  skillFiles('google');
  return out;
}

/** The declarative agent's instructions (at most 8,000 characters): the first skill in full, the rest by name. */
export function agentInstructions(skills) {
  const [first, ...rest] = skills;
  const text = `${first.body.trim()}\n\n# Other tasks\n\n${rest.map(s => `- ${s.name}: ${s.description}`).join('\n')}\n`;
  if (text.length > 8000) throw new Error(`declarative agent instructions are ${text.length} characters (limit 8000)`);
  return text;
}

// ---- Icons: deterministic PNGs (RGBA, stored deflate blocks, so the bytes never depend on the zlib version)

const CRC = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
const crc32 = buf => { let c = -1; for (const b of buf) c = CRC[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ -1) >>> 0; };
function chunk(type, data) {
  const head = Buffer.alloc(8); head.writeUInt32BE(data.length, 0); head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
function png(size, pixel) {
  const rows = [];
  for (let y = 0; y < size; y++) { const row = Buffer.alloc(1 + size * 4); for (let x = 0; x < size; x++) Buffer.from(pixel(x, y)).copy(row, 1 + x * 4); rows.push(row); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(Buffer.concat(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const rgb = hex => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
/** The color icon: the accent color with a white key-shaped mark (a ring and a shaft). */
function solidPng(size, hex) {
  const [r, g, b] = rgb(hex); const c = size / 2; const ring = size * 0.22;
  return png(size, (x, y) => mark(x, y, size, c, ring) ? [255, 255, 255, 255] : [r, g, b, 255]);
}
/** The outline icon: the same mark in white on transparent, as Teams requires. */
function outlinePng(size) {
  return png(size, (x, y) => mark(x, y, size, size / 2, size * 0.22) ? [255, 255, 255, 255] : [0, 0, 0, 0]);
}
function mark(x, y, size, c, ring) {
  const dx = x + 0.5 - c * 0.7; const dy = y + 0.5 - c; const d = Math.hypot(dx, dy);
  const inRing = d <= ring && d >= ring * 0.55;
  const inShaft = x + 0.5 >= c * 0.7 + ring * 0.9 && x + 0.5 <= size * 0.85 && Math.abs(y + 0.5 - c) <= size * 0.05;
  return inRing || inShaft;
}

export const PLUGIN_SOURCE = 'packages/plugin';
export const PLUGIN_DIST = 'packages/plugin/dist';

/** Read the source from packages/plugin/ (skills in directory-name order). */
export function readPluginSource(root = PLUGIN_SOURCE) {
  const plugin = JSON.parse(readFileSync(`${root}/plugin.json`, 'utf8'));
  const order = plugin.skills_order ?? [];
  const dirs = readdirSync(`${root}/skills`).filter(d => existsSync(`${root}/skills/${d}/SKILL.md`))
    .sort((a, b) => (order.includes(a) ? order.indexOf(a) : order.length) - (order.includes(b) ? order.indexOf(b) : order.length) || a.localeCompare(b));
  return { plugin, skills: dirs.map(dir => ({ dir, text: readFileSync(`${root}/skills/${dir}/SKILL.md`, 'utf8') })) };
}

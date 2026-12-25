// The four builds of the devicebasedauth plugin (task B17 VX8; todo/anthropic_integration.md
// §7.1, todo/openai_integration.md §7.2, todo/microsoft_integration.md §10.1,
// todo/google_integration.md §11.1) from one source in packages/plugin/: plugin.json and
// skills/<name>/SKILL.md. All hook-free. scripts/build-plugins.mjs writes them to
// packages/plugin/dist/; scripts/plugin-builds.test.js fails when they drift or the source breaks
// a rule.
import { deflateSync } from 'node:zlib';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { CONNECTOR_SITES } from '../src/services/connectors.js';

const ORIGIN = 'https://devicebasedauth.org';
export const GATEWAY_URL = `${ORIGIN}/mcp/all`;

/** Parse a SKILL.md: { name, description, body } from its YAML front matter (two keys, one line each). */
export function parseSkill(text) {
  const match = /^---\n([\s\S]*?)\n---\n\n?([\s\S]*)$/.exec(text);
  if (!match) throw new Error('SKILL.md must start with --- front matter ---');
  const meta = Object.fromEntries(match[1].split('\n').map(line => { const i = line.indexOf(':'); return [line.slice(0, i).trim(), line.slice(i + 1).trim()]; }));
  return { name: meta.name, description: meta.description, body: match[2] };
}

/** A JSON file as the generators write it. */
export const json = value => `${JSON.stringify(value, null, 2)}\n`;
const tomlString = value => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** Each skill's SKILL.md under `prefix`/skills/. */
const skillFiles = (prefix, skills) => Object.fromEntries(skills.map(s => [`${prefix}/skills/${s.dir}/SKILL.md`, s.text]));

/**
 * All build outputs as { 'claude/.mcp.json': text, 'microsoft/color.png': Buffer, … }.
 * `source`: { plugin (parsed plugin.json), skills: [{ dir, text }] }.
 */
export function buildPlugins({ plugin, skills: files }) {
  const skills = files.map(f => ({ dir: f.dir, text: f.text, ...parseSkill(f.text) }));
  return Object.assign({}, claudeBuild(plugin, skills), openaiBuild(plugin, skills), microsoftBuild(plugin, skills),
    // Power Platform (Power Automate, Power Apps, Copilot Studio, Logic Apps): one MCP custom
    // connector per server, OAuth through DBA as a registered client (MS §13.2).
    ...POWER_PLATFORM_SERVERS.map(server => powerPlatformConnector(plugin, server)),
    googleBuild(plugin, skills), mcpbBuild(plugin));
}

/**
 * Claude (Claude Code, Cowork, claude.ai): only the gateway, OAuth via DBA. Listing each site's
 * own server too would offer every tool twice; people who want one site add it by hand.
 */
function claudeBuild(plugin, skills) {
  const out = {};
  const { name, version, description, author, homepage, repository, license, keywords } = plugin;
  out['claude/.claude-plugin/plugin.json'] = json({ name, version, description, author, homepage, repository, license, keywords, privacyPolicyUrl: plugin.privacy_url });
  out['claude/.mcp.json'] = json({ mcpServers: { [name]: { type: 'http', url: GATEWAY_URL } } });
  out['claude/.claude-plugin/icon.png'] = listingIconPng(512, plugin.microsoft.accent_color);
  Object.assign(out, skillFiles('claude', skills));
  return out;
}

/** ChatGPT and Codex: one remote server per plugin, so only the gateway. */
function openaiBuild(plugin, skills) {
  const out = {};
  const { name, version, description, author, homepage, repository, license, keywords } = plugin;
  out['openai/plugin.json'] = json({ $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name, version, description, author, homepage, repository, license, keywords,
    extensions: { 'com.openai': { display_name: plugin.title, privacy_policy_url: plugin.privacy_url, terms_of_service_url: plugin.terms_url, support_url: plugin.support_url } } });
  out['openai/mcp.json'] = json({ $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { [name]: { type: 'streamable-http', url: GATEWAY_URL } } });
  Object.assign(out, skillFiles('openai', skills));
  return out;
}

/** Microsoft 365: an app package with a declarative agent whose action is the gateway. */
function microsoftBuild(plugin, skills) {
  const out = {};
  const { name, version, description, author } = plugin;
  const ms = plugin.microsoft;
  out['microsoft/manifest.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/teams/v1.30/MicrosoftTeams.schema.json', manifestVersion: '1.30', version, id: ms.app_id,
    developer: { name: author.name, websiteUrl: author.url, privacyUrl: plugin.privacy_url, termsOfUseUrl: plugin.terms_url },
    name: { short: plugin.title.slice(0, 30), full: plugin.title }, description: { short: description.slice(0, 77).replace(/\s+\S*$/, '') + '…', full: description },
    icons: { color: 'color.png', outline: 'outline.png' }, accentColor: ms.accent_color,
    copilotAgents: { declarativeAgents: [{ id: name, file: 'declarativeAgent.json' }] }, validDomains: ['devicebasedauth.org']
  });
  out['microsoft/declarativeAgent.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/copilot/declarative-agent/v1.9/schema.json', version: 'v1.9', name: plugin.title, description,
    instructions: agentInstructions(skills), actions: [{ id: 'gateway', file: 'ai-plugin.json' }],
    agent_skills: microsoftAgentSkills(skills),
    conversation_starters: [{ title: 'What can you do?', text: 'What can this connection do on hashbin, cronly and subetha?' }, { title: 'Balances', text: 'What are my balances?' }, { title: 'Upcoming runs', text: 'Which cronly jobs run next, and what will they cost?' }]
  });
  out['microsoft/ai-plugin.json'] = json({
    $schema: 'https://developer.microsoft.com/json-schemas/copilot/plugin/v2.4/schema.json', schema_version: 'v2.4', name_for_human: plugin.title, namespace: name,
    description_for_human: description, logo_url: `${ORIGIN}/favicon.svg`, legal_info_url: plugin.terms_url, privacy_policy_url: plugin.privacy_url,
    functions: [],
    runtimes: [{ type: 'RemoteMCPServer', auth: { type: 'OAuthPluginVault', reference_id: ms.oauth_reference_id }, spec: { url: GATEWAY_URL }, run_for_functions: ['*'] }]
  });
  out['microsoft/color.png'] = solidPng(192, ms.accent_color, 255);
  out['microsoft/outline.png'] = outlinePng(32);
  Object.assign(out, skillFiles('microsoft', skills));
  return out;
}

/** Antigravity (mcp_config.json) and Gemini CLI (gemini-extension.json, GEMINI.md, commands). */
function googleBuild(plugin, skills) {
  const out = {};
  const { name, version, description } = plugin;
  out['google/mcp_config.json'] = json({ mcpServers: { [name]: { serverUrl: GATEWAY_URL } } });
  out['google/gemini-extension.json'] = json({ name, version, description, mcpServers: { [name]: { httpUrl: GATEWAY_URL } }, contextFileName: 'GEMINI.md' });
  out['google/GEMINI.md'] = `# ${plugin.title}\n\n${description}\n\n${skills.map(s => `## Skill: ${s.name}\n\n${s.description}\n\n${s.body.replace(/^# .*\n\n/, '').replace(/^## /gm, '### ')}`).join('\n')}`;
  for (const s of skills) out[`google/commands/dba/${s.dir}.toml`] = `description = ${tomlString(s.description)}\nprompt = ${tomlString(`Follow the "Skill: ${s.name}" section of GEMINI.md for this request: {{args}}`)}\n`;
  Object.assign(out, skillFiles('google', skills));
  return out;
}

/**
 * Desktop Extension (.mcpb, AN4 §7.2): runs `dba mcp` locally so the device private key stays
 * in the OS keychain or TPM and every MCP call carries a fresh ES256 DPoP proof.
 */
function mcpbBuild(plugin) {
  const out = {};
  const { name, version, description, author, homepage, repository, license } = plugin;
  out['mcpb/manifest.json'] = json({
    manifest_version: '0.3',
    name,
    display_name: `${plugin.title} (device-bound)`,
    version,
    description: `${description} Runs dba mcp locally so the private key stays in your OS keychain or TPM.`,
    author,
    homepage,
    repository: { type: 'git', url: repository },
    license,
    icon: 'icon.png',
    privacy_policies: [plugin.privacy_url],
    server: {
      type: 'node',
      entry_point: 'server/index.mjs',
      mcp_config: {
        command: 'node',
        args: ['${__dirname}/server/index.mjs'],
        env: { DBA_MCP_SITE: '${user_config.site}', DBA_PROFILE: '${user_config.profile}' }
      }
    },
    user_config: {
      site: {
        type: 'string',
        title: 'Site',
        description: 'MCP server to reach with your enrolled device key: dba, hashbin, cronly, subetha, or an https://…/mcp URL.',
        default: 'dba',
        required: false
      },
      profile: {
        type: 'string',
        title: 'DBA CLI profile',
        description: 'Local `dba` CLI profile enrolled with `dba enroll` (key stays in your OS keychain or TPM).',
        default: 'default',
        required: false
      }
    },
    compatibility: { platforms: ['darwin', 'win32', 'linux'], runtimes: { node: '>=22.0.0' } }
  });
  out['mcpb/server/index.mjs'] = mcpbLauncher();
  out['mcpb/icon.png'] = listingIconPng(512, plugin.microsoft.accent_color);
  out['mcpb/README.md'] = `# ${plugin.title} Desktop Extension (.mcpb)\n\nConnects Claude Desktop (or any MCPB host) to ${ORIGIN}, hashbin.org, cronly.org or subetha.us using your machine's enrolled device key and DPoP proofs via \`dba mcp\`. The private key stays in your OS keychain or TPM and never leaves this computer.\n\n## Setup\n\n1. Install the CLI: \`npm install -g @devicebasedauth/cli\` (Node 22+).\n2. Enroll this computer: \`dba enroll --aud devicebasedauth.org --action dba:account:read --action dba:credentials:read\` (or for a sibling site such as \`--aud hashbin.org\`).\n3. Install the \`.mcpb\` bundle in Claude Desktop and pick the \`site\` and \`profile\`.\n`;
  return out;
}

/** Zero-dependency launcher bundled inside the .mcpb archive; invokes `dba mcp` without a shell. */
function mcpbLauncher() {
  return `// Desktop Extension (.mcpb) launcher for \`dba mcp\` (task B17 VX9, AN4 §7.2).
import { spawn } from 'node:child_process';

const site = (process.env.DBA_MCP_SITE || 'dba').trim() || 'dba';
const profile = (process.env.DBA_PROFILE || 'default').trim() || 'default';
if (!/^[A-Za-z0-9._-]{1,64}$/.test(profile)) {
  process.stderr.write('dba-mcpb: invalid DBA_PROFILE name\\n');
  process.exit(1);
}
const bin = process.env.DBA_BIN || 'dba';
const child = spawn(bin, ['--profile', profile, 'mcp', '--site', site], { stdio: 'inherit', shell: false });
child.on('error', error => {
  const hint = error.code === 'ENOENT' ? ' Install it with: npm install -g @devicebasedauth/cli' : '';
  process.stderr.write(\`dba-mcpb: could not run \${bin}: \${error.message}.\${hint}\\n\`);
  process.exit(1);
});
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
child.on('exit', (code, signal) => { process.exit(signal ? 1 : (code ?? 0)); });
`;
}

/** Skill folders scoped to the declarative agent, which owns the gateway MCP action (MS7). */
export function microsoftAgentSkills(skills) {
  if (skills.length > 8) throw new Error('Microsoft declarative agents support at most 8 skills');
  for (const { dir, body } of skills) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(dir)) throw new Error(`Invalid Microsoft skill directory: ${dir}`);
    if (body.length >= 20_000) throw new Error(`Microsoft skill ${dir} instructions must be under 20,000 characters`);
  }
  return skills.map(({ dir }) => ({ folder: `skills/${dir}` }));
}

/**
 * The MCP servers that get a Power Platform connector: the gateway, DBA's own and each site's.
 * `key` names the folder; a site's connector reaches the site directly with a DBA connector token.
 */
export const POWER_PLATFORM_SERVERS = Object.freeze([
  { key: 'gateway', title: 'devicebasedauth.org sites', url: GATEWAY_URL, summary: 'hashbin.org, cronly.org and subetha.us through one devicebasedauth.org connection' },
  { key: 'devicebasedauth', title: 'devicebasedauth.org', url: `${ORIGIN}/mcp`, summary: 'Your devicebasedauth.org account: balance, credentials, gate requests' },
  ...CONNECTOR_SITES.map(({ site, resources }) => ({ key: site.namespace, title: site.name, url: resources[0], summary: `${site.name} through its own MCP server, signed in with devicebasedauth.org` }))
]);

/**
 * One Power Platform MCP connector (`x-ms-agentic-protocol: mcp-streamable-1.0`): its OpenAPI 2.0
 * definition and properties for `pac connector create`. `clientId` is a placeholder for the
 * registered client's id (dashboard, preset power-platform, resource = this server's URL), since
 * Power Platform's generic OAuth provider sends no `resource`.
 */
function powerPlatformConnector(plugin, server) {
  const url = new URL(server.url);
  const dir = `power-platform/${server.key}`;
  return {
    [`${dir}/apiDefinition.swagger.json`]: json({
      swagger: '2.0',
      info: { title: server.title, description: `${server.summary}. MCP server; every permission is approved and revocable at devicebasedauth.org.`, version: plugin.version, contact: { name: plugin.author.name, url: plugin.author.url } },
      host: url.host, basePath: '/', schemes: ['https'], consumes: [], produces: [],
      paths: { [url.pathname]: { post: { summary: server.title, description: server.summary, operationId: 'InvokeMCP', 'x-ms-agentic-protocol': 'mcp-streamable-1.0', responses: { 200: { description: 'Success' } } } } },
      securityDefinitions: { oauth2: { type: 'oauth2', flow: 'accessCode', authorizationUrl: `${ORIGIN}/oauth/authorize`, tokenUrl: `${ORIGIN}/oauth/token`, scopes: {} } },
      security: [{ oauth2: [] }],
      'x-ms-connector-metadata': [{ propertyName: 'Website', propertyValue: plugin.author.url }, { propertyName: 'Privacy policy', propertyValue: plugin.privacy_url }, { propertyName: 'Categories', propertyValue: 'Productivity;IT Operations' }]
    }),
    [`${dir}/apiProperties.json`]: json({
      properties: {
        connectionParameters: { token: { type: 'oauthSetting', oAuthSettings: {
          identityProvider: 'oauth2', clientId: POWER_PLATFORM_CLIENT_PLACEHOLDER, scopes: [], redirectMode: 'GlobalPerConnector', redirectUrl: 'https://global.consent.azure-apim.net/redirect',
          properties: { IsFirstParty: 'False', IsOnbehalfofLoginSupported: false },
          customParameters: { authorizationUrl: { value: `${ORIGIN}/oauth/authorize` }, tokenUrl: { value: `${ORIGIN}/oauth/token` }, refreshUrl: { value: `${ORIGIN}/oauth/token` } }
        } } },
        iconBrandColor: plugin.microsoft.accent_color, capabilities: [], policyTemplateInstances: [], publisher: plugin.author.name, stackOwner: plugin.author.name
      }
    })
  };
}

/** Replaced by the registered client's id before (or after) `pac connector create`. */
const POWER_PLATFORM_CLIENT_PLACEHOLDER = 'CLIENT_ID_FROM_DEVICEBASEDAUTH_DASHBOARD';

/** The declarative agent's instructions (at most 8,000 characters): setup in full, then skill names. */
function agentInstructions(skills) {
  const [first, ...rest] = skills;
  const text = `${first.body.trim()}\n\n# Other tasks\n\nLoad the corresponding packaged skill before carrying out one of these tasks:\n\n${rest.map(s => `- ${s.name}: ${s.description}`).join('\n')}\n`;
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
// A two-color palette keeps the 512px listing icon below the repository's image limit even
// with deterministic stored deflate blocks (RGBA would take over a MiB).
function listingIconPng(size, hex) {
  const stride = Math.ceil(size / 8);
  const rows = Buffer.alloc(size * (1 + stride));
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    if (mark(x, y, size, size / 2, size * 0.22)) rows[y * (1 + stride) + 1 + (x >> 3)] |= 1 << (7 - (x & 7));
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 1; ihdr[9] = 3;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('PLTE', Buffer.from([...rgb(hex), 255, 255, 255])), chunk('IDAT', deflateSync(rows, { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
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

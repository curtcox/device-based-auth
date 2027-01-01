/**
 * Tool catalogs (task B17 VX8, todo/vendor_integrations.md §4): one `dba-tools/1` document per
 * site describing its MCP tools for every AI client at once (Claude, ChatGPT, Copilot, Gemini):
 * name, title, description, input schema, output schema where the site has one, all four annotation hints set explicitly, the OAuth
 * scopes a call needs, and which result fields carry third-party content. A tool name never
 * changes meaning; a removed tool is listed under `removed` through its deprecation window.
 * Each site generates its own catalog; DBA keeps copies in spec/tools/ (scripts/sync-tool-catalogs.mjs)
 * for the gateway and plugin builds, and checks them all with validateToolCatalog.
 */
import { toolUiMeta } from './mcp-apps.js';

export const TOOL_CATALOG_FORMAT = 'dba-tools/1';
const HINTS = Object.freeze(['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']);
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const UI_URI = /^ui:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[a-z0-9-]+$/;

const isText = (value, max) => typeof value === 'string' && value !== '' && value.length <= max;
const isDomain = value => typeof value === 'string' && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(value);
const optional = (value, ok) => value === undefined || ok(value);

/** What each tool must satisfy: [whether it does, the problem when it does not], in report order. */
const TOOL_RULES = [
  [t => isText(t.title, 60), 'title is required (at most 60 characters)'],
  [t => typeof t.description === 'string' && t.description.length >= 10, 'description is required'],
  [t => t.inputSchema?.type === 'object', 'inputSchema must be an object schema'],
  [t => optional(t.outputSchema, v => v?.type === 'object'), 'outputSchema must be an object schema (structuredContent is always an object)'],
  ...HINTS.map(hint => [t => typeof t.annotations?.[hint] === 'boolean', `annotations.${hint} must be set explicitly`]),
  [t => !(t.annotations?.readOnlyHint && t.annotations.destructiveHint), 'a read-only tool cannot be destructive'],
  [t => Array.isArray(t.securitySchemes) && t.securitySchemes.length > 0 && t.securitySchemes.every(s => ['oauth2', 'noauth'].includes(s?.type)), 'securitySchemes must list oauth2 and/or noauth'],
  [t => Array.isArray(t.third_party_content), 'third_party_content must list result fields (empty when none)'],
  [t => optional(t.dry_run, v => typeof v === 'boolean'), 'dry_run must be true or false (true: the site answers the J8 dry-run meta without side effects)'],
  [t => optional(t.ui_resource, v => typeof v === 'string' && UI_URI.test(v)), 'ui_resource must be a ui://<site>/<slug> URI'],
  ...['invoking', 'invoked'].map(field => [t => optional(t[field], v => isText(v, 64)), `${field} must be a non-empty string of at most 64 characters`])
];

function removedProblems(removed, names) {
  const problems = [];
  if (names.has(removed?.name)) problems.push(`removed ${removed?.name}: still listed as a tool`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(removed?.removed_at ?? '')) problems.push(`removed ${removed?.name}: removed_at must be a date`);
  return problems;
}

/**
 * Problems with a catalog (empty when valid).
 * @param {object} catalog
 * @returns {string[]}
 */
export function validateToolCatalog(catalog) {
  const problems = [];
  if (catalog?.format !== TOOL_CATALOG_FORMAT) return [`format must be ${TOOL_CATALOG_FORMAT}`];
  if (!isDomain(catalog.site)) problems.push('site must be a domain name');
  if (typeof catalog.mcp_url !== 'string' || !catalog.mcp_url.startsWith(`https://${catalog.site}/`)) problems.push('mcp_url must be an https URL on the site');
  if (!Array.isArray(catalog.tools) || !catalog.tools.length) return [...problems, 'tools must be a non-empty list'];
  const names = new Set();
  for (const [i, tool] of catalog.tools.entries()) {
    const at = `tools[${i}] ${tool?.name ?? ''}`.trim();
    if (!NAME.test(tool?.name ?? '')) problems.push(`${at}: name must be snake_case`);
    if (names.has(tool.name)) problems.push(`${at}: duplicate name`);
    names.add(tool.name);
    for (const [ok, problem] of TOOL_RULES) if (!ok(tool)) problems.push(`${at}: ${problem}`);
  }
  return [...problems, ...[...catalog.removed ?? []].flatMap(removed => removedProblems(removed, names))];
}

/** The tools/list entry an MCP server returns for a catalog tool (annotations and UI metadata included). */
export function listedTool(tool) {
  const { name, title, description, inputSchema, outputSchema, annotations } = tool;
  const _meta = toolUiMeta(tool);
  return { name, title, description, inputSchema, ...(outputSchema ? { outputSchema } : {}), annotations: { title, ...annotations }, ...(_meta ? { _meta } : {}) };
}

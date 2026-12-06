/**
 * Tool catalogs (STATUS B17 VX8, todo/vendor_integrations.md §4): one `dba-tools/1` document per
 * site describing its MCP tools for every AI client at once (Claude, ChatGPT, Copilot, Gemini):
 * name, title, description, input schema, all four annotation hints set explicitly, the OAuth
 * scopes a call needs, and which result fields carry third-party content. A tool name never
 * changes meaning; a removed tool is listed under `removed` through its deprecation window.
 * Each site generates its own catalog; DBA keeps copies in spec/tools/ (scripts/sync-tool-catalogs.mjs)
 * for the gateway and plugin builds, and checks them all with validateToolCatalog.
 */
import { toolUiMeta } from './mcp-apps.js';

export const TOOL_CATALOG_FORMAT = 'dba-tools/1';
export const HINTS = Object.freeze(['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']);
const NAME = /^[a-z][a-z0-9_]{1,63}$/;
const UI_URI = /^ui:\/\/[a-z0-9.-]+\.[a-z]{2,}\/[a-z0-9-]+$/;

/**
 * Problems with a catalog (empty when valid).
 * @param {object} catalog
 * @returns {string[]}
 */
export function validateToolCatalog(catalog) {
  const problems = [];
  if (catalog?.format !== TOOL_CATALOG_FORMAT) return [`format must be ${TOOL_CATALOG_FORMAT}`];
  if (typeof catalog.site !== 'string' || !/^[a-z0-9.-]+\.[a-z]{2,}$/.test(catalog.site)) problems.push('site must be a domain name');
  if (typeof catalog.mcp_url !== 'string' || !catalog.mcp_url.startsWith(`https://${catalog.site}/`)) problems.push('mcp_url must be an https URL on the site');
  if (!Array.isArray(catalog.tools) || !catalog.tools.length) return [...problems, 'tools must be a non-empty list'];
  const names = new Set();
  for (const [i, tool] of catalog.tools.entries()) {
    const at = `tools[${i}] ${tool?.name ?? ''}`.trim();
    if (!NAME.test(tool?.name ?? '')) problems.push(`${at}: name must be snake_case`);
    if (names.has(tool.name)) problems.push(`${at}: duplicate name`);
    names.add(tool.name);
    if (typeof tool.title !== 'string' || !tool.title || tool.title.length > 60) problems.push(`${at}: title is required (at most 60 characters)`);
    if (typeof tool.description !== 'string' || tool.description.length < 10) problems.push(`${at}: description is required`);
    if (tool.inputSchema?.type !== 'object') problems.push(`${at}: inputSchema must be an object schema`);
    for (const hint of HINTS) if (typeof tool.annotations?.[hint] !== 'boolean') problems.push(`${at}: annotations.${hint} must be set explicitly`);
    if (tool.annotations?.readOnlyHint && tool.annotations.destructiveHint) problems.push(`${at}: a read-only tool cannot be destructive`);
    if (!Array.isArray(tool.securitySchemes) || !tool.securitySchemes.length || tool.securitySchemes.some(s => !['oauth2', 'noauth'].includes(s?.type))) problems.push(`${at}: securitySchemes must list oauth2 and/or noauth`);
    if (!Array.isArray(tool.third_party_content)) problems.push(`${at}: third_party_content must list result fields (empty when none)`);
    if (tool.dry_run !== undefined && typeof tool.dry_run !== 'boolean') problems.push(`${at}: dry_run must be true or false (true: the site answers the J8 dry-run meta without side effects)`);
    if (tool.ui_resource !== undefined && (typeof tool.ui_resource !== 'string' || !UI_URI.test(tool.ui_resource))) problems.push(`${at}: ui_resource must be a ui://<site>/<slug> URI`);
    for (const field of ['invoking', 'invoked']) {
      if (tool[field] !== undefined && (typeof tool[field] !== 'string' || !tool[field] || tool[field].length > 64)) problems.push(`${at}: ${field} must be a non-empty string of at most 64 characters`);
    }
  }
  for (const removed of catalog.removed ?? []) {
    if (names.has(removed?.name)) problems.push(`removed ${removed?.name}: still listed as a tool`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(removed?.removed_at ?? '')) problems.push(`removed ${removed?.name}: removed_at must be a date`);
  }
  return problems;
}

/** The tools/list entry an MCP server returns for a catalog tool (annotations and UI metadata included). */
export function listedTool(tool) {
  const { name, title, description, inputSchema, annotations } = tool;
  const _meta = toolUiMeta(tool);
  return { name, title, description, inputSchema, annotations: { title, ...annotations }, ...(_meta ? { _meta } : {}) };
}

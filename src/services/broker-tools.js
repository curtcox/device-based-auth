/**
 * Model-broker tool inspection (task B17 VX10): classifies tools declared on Claude, OpenAI
 * and Gemini broker calls into vendor-neutral permissions (`function:<name>` for client-side
 * function tools, or a named server tool from BROKER_SERVER_TOOLS). Unknown tool types, remote
 * MCP servers and containers fail closed before any charge or link exchange.
 */
import { assert, isObject } from '../utils/errors.js';
import { BROKER_SERVER_TOOLS } from '../../packages/verify/src/index.js';

const TOOL_NAME = /^[A-Za-z0-9_.-]{1,128}$/;
const MAX_TOOLS = 128;
const MAX_GEMINI_TOOL_GROUPS = 32;

/** True when a normalized requested tool name is a vendor-executed server tool. */
export const isServerTool = tool => BROKER_SERVER_TOOLS.includes(tool);

/**
 * Explicit opt-in header for unrestricted `models:invoke` callers (sessions / API keys):
 * `DBA-Allow-Server-Tools: web_search, code_execution`. Cannot widen a device grant.
 */
export function parseAllowedServerTools(request) {
  const raw = request.headers.get('DBA-Allow-Server-Tools');
  if (!raw || !raw.trim()) return [];
  const list = raw.split(',').map(s => s.trim()).filter(Boolean);
  for (const item of list) {
    assert(BROKER_SERVER_TOOLS.includes(item), 'invalid_request', `Unknown server tool "${item}" in DBA-Allow-Server-Tools (allowed: ${BROKER_SERVER_TOOLS.join(', ')})`);
  }
  return [...new Set(list)];
}

function claudeServerTool(type) {
  if (/^web_search_\d{8}$/.test(type)) return 'web_search';
  if (/^web_fetch_\d{8}$/.test(type)) return 'web_fetch';
  if (/^code_execution_\d{8}$/.test(type)) return 'code_execution';
  return null;
}

function openaiServerTool(type) {
  if (type === 'web_search' || type === 'web_search_preview' || /^web_search_preview_\d{4}_\d{2}_\d{2}$/.test(type)) return 'web_search';
  if (type === 'code_interpreter') return 'code_execution';
  if (type === 'file_search') return 'file_search';
  if (type === 'image_generation') return 'image_generation';
  return null;
}

function extractClaudeTools(body) {
  if (body.tools === undefined) {
    assert(body.tool_choice === undefined, 'invalid_request', 'tool_choice requires tools');
    return [];
  }
  assert(Array.isArray(body.tools) && body.tools.length <= MAX_TOOLS, 'invalid_tool', `tools must be an array of at most ${MAX_TOOLS} entries`);
  const functions = new Set(); const requested = new Set();
  for (const entry of body.tools) {
    assert(isObject(entry), 'invalid_tool', 'Each tool must be a JSON object');
    if (entry.type === undefined || entry.type === 'custom') {
      assert(typeof entry.name === 'string' && TOOL_NAME.test(entry.name), 'invalid_tool', 'Function tool name must be 1–128 of [A-Za-z0-9_.-]');
      functions.add(entry.name); requested.add(`function:${entry.name}`);
    } else {
      assert(typeof entry.type === 'string', 'invalid_tool', 'Tool type must be a string');
      const server = claudeServerTool(entry.type);
      assert(server, 'tools_not_allowed', `The broker does not allow Claude tool type "${entry.type}"`, 400, { tool_type: entry.type });
      requested.add(server);
    }
  }
  if (body.tool_choice !== undefined) {
    assert(isObject(body.tool_choice) && ['auto', 'any', 'none', 'tool'].includes(body.tool_choice.type), 'invalid_tool_choice', 'tool_choice must have type auto, any, none or tool');
    if (body.tool_choice.type === 'tool') {
      assert(typeof body.tool_choice.name === 'string' && functions.has(body.tool_choice.name), 'invalid_tool_choice', 'tool_choice.name must name a declared function tool');
    }
  }
  return [...requested];
}

function extractOpenaiTools(body) {
  if (body.tools === undefined) {
    assert(body.tool_choice === undefined, 'invalid_request', 'tool_choice requires tools');
    return [];
  }
  assert(Array.isArray(body.tools) && body.tools.length <= MAX_TOOLS, 'invalid_tool', `tools must be an array of at most ${MAX_TOOLS} entries`);
  const functions = new Set(); const builtins = new Set(); const requested = new Set();
  for (const entry of body.tools) {
    assert(isObject(entry) && typeof entry.type === 'string', 'invalid_tool', 'Each tool must be a JSON object with a string type');
    if (entry.type === 'function') {
      assert(typeof entry.name === 'string' && TOOL_NAME.test(entry.name), 'invalid_tool', 'Function tool name must be 1–128 of [A-Za-z0-9_.-]');
      functions.add(entry.name); requested.add(`function:${entry.name}`);
    } else {
      const server = openaiServerTool(entry.type);
      assert(server, 'tools_not_allowed', `The broker does not allow OpenAI tool type "${entry.type}"`, 400, { tool_type: entry.type });
      builtins.add(entry.type); requested.add(server);
    }
  }
  if (body.tool_choice !== undefined) {
    if (typeof body.tool_choice === 'string') {
      assert(['auto', 'none', 'required'].includes(body.tool_choice), 'invalid_tool_choice', 'tool_choice string must be auto, none or required');
    } else {
      assert(isObject(body.tool_choice) && typeof body.tool_choice.type === 'string', 'invalid_tool_choice', 'tool_choice must be a valid string or object');
      if (body.tool_choice.type === 'function') {
        assert(typeof body.tool_choice.name === 'string' && functions.has(body.tool_choice.name), 'invalid_tool_choice', 'tool_choice.name must name a declared function tool');
      } else {
        assert(builtins.has(body.tool_choice.type), 'invalid_tool_choice', 'tool_choice.type must name a declared tool');
      }
    }
  }
  return [...requested];
}

/** Gemini's own tools the broker forwards, and the names grants use for them. */
const GEMINI_BUILTINS = { googleSearch: 'web_search', googleSearchRetrieval: 'web_search', urlContext: 'web_fetch', codeExecution: 'code_execution' };

function checkGeminiToolConfig(toolConfig, functions) {
  assert(isObject(toolConfig) && Object.keys(toolConfig).every(k => k === 'functionCallingConfig'), 'invalid_tool_choice', 'toolConfig may contain only functionCallingConfig');
  const cfg = toolConfig.functionCallingConfig;
  if (cfg === undefined) return;
  assert(isObject(cfg) && Object.keys(cfg).every(k => k === 'mode' || k === 'allowedFunctionNames'), 'invalid_tool_choice', 'functionCallingConfig may contain only mode and allowedFunctionNames');
  assert(cfg.mode === undefined || ['AUTO', 'ANY', 'NONE', 'VALIDATED'].includes(cfg.mode), 'invalid_tool_choice', 'functionCallingConfig.mode must be AUTO, ANY, NONE or VALIDATED');
  assert(cfg.allowedFunctionNames === undefined || (Array.isArray(cfg.allowedFunctionNames) && cfg.allowedFunctionNames.every(n => typeof n === 'string' && functions.has(n))), 'invalid_tool_choice', 'allowedFunctionNames must name declared function declarations');
}

function extractGeminiTools(body) {
  if (body.tools === undefined) {
    assert(body.toolConfig === undefined, 'invalid_request', 'toolConfig requires tools');
    return [];
  }
  assert(Array.isArray(body.tools) && body.tools.length <= MAX_GEMINI_TOOL_GROUPS, 'invalid_tool', `tools must be an array of at most ${MAX_GEMINI_TOOL_GROUPS} entries`);
  const functions = new Set(); const requested = new Set(); let fnCount = 0;
  for (const entry of body.tools) {
    assert(isObject(entry) && Object.keys(entry).length >= 1, 'invalid_tool', 'Each Gemini tool entry must be a non-empty JSON object');
    for (const key of Object.keys(entry)) {
      if (key === 'functionDeclarations') {
        assert(Array.isArray(entry.functionDeclarations), 'invalid_tool', 'functionDeclarations must be an array');
        for (const fn of entry.functionDeclarations) {
          assert(isObject(fn) && typeof fn.name === 'string' && TOOL_NAME.test(fn.name), 'invalid_tool', 'Each function declaration needs a name of 1–128 [A-Za-z0-9_.-]');
          fnCount += 1;
          assert(fnCount <= MAX_TOOLS, 'invalid_tool', `At most ${MAX_TOOLS} function declarations are allowed`);
          functions.add(fn.name); requested.add(`function:${fn.name}`);
        }
      } else {
        assert(Object.hasOwn(GEMINI_BUILTINS, key), 'tools_not_allowed', `The broker does not allow Gemini tool "${key}"`, 400, { tool_type: key });
        requested.add(GEMINI_BUILTINS[key]);
      }
    }
  }
  if (body.toolConfig !== undefined) checkGeminiToolConfig(body.toolConfig, functions);
  return [...requested];
}

/** Validate and return the normalized list of tools requested by a broker body. */
export function extractRequestedTools(family, body) {
  if (family === 'claude') return extractClaudeTools(body);
  if (family === 'openai') return extractOpenaiTools(body);
  if (family === 'gemini') return extractGeminiTools(body);
  return [];
}

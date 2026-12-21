/**
 * Local stdio MCP bridge (task B17 VX9, AN4 §7.2, MS12 §12.5): reads JSON-RPC 2.0 lines from a
 * desktop MCP host (Claude Desktop via .mcpb, local agents, Windows Agent Registry) and forwards
 * each message to a site's Streamable HTTP /mcp endpoint signed with this machine's device
 * credential and a fresh ES256 DPoP proof. Private keys never leave the OS keychain or TPM.
 */
import { UsageError } from './errors.js';
import { deviceHeaders } from './device-key.js';
import { confirmationHeaders } from './gates.js';
import { MAX_TIMED_RETRIES } from './client.js';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);

/** Built-in MCP site aliases mapped to their Streamable HTTP endpoints. */
export const MCP_SITES = Object.freeze({
  hashbin: 'https://hashbin.org/mcp',
  'hashbin.org': 'https://hashbin.org/mcp',
  cronly: 'https://cronly.org/mcp',
  'cronly.org': 'https://cronly.org/mcp',
  subetha: 'https://subetha.us/mcp',
  'subetha.us': 'https://subetha.us/mcp'
});

/**
 * Resolve a `--site` argument (`dba`, `hashbin`, `cronly`, `subetha`, or an explicit https:// or
 * loopback http:// URL) to an MCP endpoint URL.
 */
export function mcpEndpoint(origin, target = 'dba') {
  const raw = String(target ?? 'dba').trim();
  if (!raw) throw new UsageError('Site must be dba, hashbin, cronly, subetha, or an https://…/mcp URL');
  const lower = raw.toLowerCase();
  if (lower === 'dba' || lower === 'devicebasedauth' || lower === 'devicebasedauth.org') {
    return `${new URL(origin).origin}/mcp`;
  }
  if (Object.hasOwn(MCP_SITES, lower)) return MCP_SITES[lower];
  let url;
  try { url = new URL(raw); } catch {
    throw new UsageError(`Unknown site or invalid MCP URL: ${raw}`);
  }
  const okScheme = url.protocol === 'https:' || (url.protocol === 'http:' && LOOPBACK.has(url.hostname));
  if (!okScheme || url.username || url.password) {
    throw new UsageError('MCP endpoint must be an https:// URL (or http:// on localhost/127.0.0.1) with no embedded credentials');
  }
  return url.toString();
}

/** Extract JSON objects from a text/event-stream body (`data:` frames). */
export function parseSseJson(text) {
  const messages = [];
  let dataLines = [];
  const flush = () => {
    if (!dataLines.length) return;
    const payload = dataLines.join('\n').trim();
    dataLines = [];
    if (!payload || payload === '[DONE]') return;
    try { messages.push(JSON.parse(payload)); } catch { /* ignore non-JSON SSE keepalives */ }
  };
  for (const line of String(text).split(/\r?\n/)) {
    if (!line) flush();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart());
  }
  flush();
  return messages;
}

function rpcError(id, code, message, data) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message, ...(data ? { data } : {}) } };
}

/** One line from the host: { message }, { problem } to answer with, or {} for a blank line. */
function readMessage(line) {
  const trimmed = String(line ?? '').trim();
  if (!trimmed) return {};
  let message;
  try { message = JSON.parse(trimmed); } catch { return { problem: rpcError(null, -32700, 'Parse error: expected a JSON-RPC 2.0 object per line') }; }
  const valid = message && typeof message === 'object' && !Array.isArray(message) && message.jsonrpc === '2.0' && typeof message.method === 'string';
  return valid ? { message } : { problem: rpcError(message?.id, -32600, 'Invalid Request: expected jsonrpc "2.0" and a string method') };
}

/** What the host reads for the site's answer to request `id`. */
function repliesFrom({ networkError, response, text, json }, id) {
  if (networkError) return [rpcError(id, -32000, networkError, { code: 'network_error' })];
  if (!response.ok) {
    const data = { status: response.status, ...(json && typeof json === 'object' ? json : { body: text.slice(0, 500) }) };
    return [rpcError(id, -32000, json?.error || `MCP server answered HTTP ${response.status}`, data)];
  }
  if (response.status === 202 || response.status === 204 || !text.trim()) return [];
  if ((response.headers.get('Content-Type') || '').includes('text/event-stream')) {
    const parsed = parseSseJson(text);
    return parsed.length ? parsed : [rpcError(id, -32000, 'MCP server returned an empty event stream')];
  }
  return [json ?? rpcError(id, -32000, 'MCP server returned non-JSON response', { status: response.status })];
}

/**
 * Create a line-oriented MCP stdio bridge that signs every POST to `url` with a fresh DPoP proof
 * from `getDevice()`, answers `401 use_dpop_nonce` (and timed RTT nonces), and attaches
 * `DBA-Confirmation` when `getConfirmation` returns one.
 *
 * `handleLine(line)` returns an array of JSON-RPC response objects to write to stdout (empty for
 * blank lines and accepted notifications).
 */
export function createMcpBridge({ url, getDevice, getConfirmation, fetch = (...args) => globalThis.fetch(...args) }) {
  const targetOrigin = new URL(url).origin;
  let nonce;

  async function sendOnce(device, confirmation, body) {
    const headers = {
      Accept: 'application/json, text/event-stream',
      'Content-Type': 'application/json',
      ...await deviceHeaders({ ...device, method: 'POST', url, nonce }),
      ...(confirmation ? confirmationHeaders(confirmation) : {})
    };
    let response;
    try {
      response = await fetch(url, { method: 'POST', headers, body, redirect: 'manual' });
    } catch (error) {
      return { networkError: `Could not reach ${targetOrigin}: ${error.cause?.message || error.message}` };
    }
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* SSE or plain text */ }
    const nextNonce = response.headers.get('DPoP-Nonce') || (typeof json?.dpop_nonce === 'string' ? json.dpop_nonce : null);
    const challenged = response.status === 401 && json?.code === 'use_dpop_nonce' && !!nextNonce && nextNonce !== nonce;
    if (nextNonce) nonce = nextNonce;
    return { response, text, json, challenged };
  }

  /** Send the message, answering a nonce challenge once, or as often as a timed one asks. */
  async function send(device, confirmation, body) {
    let result = await sendOnce(device, confirmation, body);
    if (!result.challenged) return result;
    let retries = 0; let timed = false;
    const timedChallenge = () => Number.isSafeInteger(result.json?.rtt?.samples_left);
    while (result.challenged && retries < (timedChallenge() ? MAX_TIMED_RETRIES : 1)) {
      timed ||= timedChallenge(); retries++;
      result = await sendOnce(device, confirmation, body);
    }
    if (timed) nonce = undefined;
    return result;
  }

  async function handleLine(line) {
    const { message, problem } = readMessage(line);
    if (!message) return problem ? [problem] : [];
    // A notification has no id and never gets an answer, whatever happens to it.
    const answer = replies => message.id === undefined ? [] : replies;
    let device;
    let confirmation;
    try {
      device = await getDevice();
      confirmation = getConfirmation ? await getConfirmation(device) : null;
    } catch (error) {
      return answer([rpcError(message.id, -32000, error.message || 'Could not load device credential', { code: error.code || 'device_error' })]);
    }
    return answer(repliesFrom(await send(device, confirmation, JSON.stringify(message)), message.id));
  }

  return { url, handleLine };
}

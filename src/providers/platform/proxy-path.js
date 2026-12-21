import { assert } from '../../utils/errors.js';

const hasControlChar = s => [...s].some(ch => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);

/**
 * The path a platform proxy request names under its provider's API, without leading slashes and
 * after `strip` (a provider's own version prefix). Refuses an empty or overlong path and any that
 * could climb out of the API root or smuggle a control character (`..`, `\`, `//`).
 */
export function cleanProxyPath(raw, strip = null) {
  let path = String(raw ?? '').replace(/^\/+/, '');
  if (strip) path = path.replace(strip, '');
  assert(path.length > 0 && path.length <= 1024, 'invalid_path', 'Proxy path is empty or too long');
  assert(!path.includes('..') && !path.includes('\\') && !path.includes('//') && !hasControlChar(path), 'invalid_path', 'Proxy path contains forbidden segments or characters');
  return path;
}

export const READ = ['GET', 'HEAD'];

/**
 * The first of a provider's proxy rules a request fits, as `{ rule, action, resources }`, or null.
 * A rule is `{ path: RegExp, methods?: string[], query?, action, resources?(match, request) }`:
 * `query` holds parameters the request must carry; `action` is one action, or `[read, write]` by
 * method; `resources` names what the request touches.
 * @param {{ method: string, path: string, searchParams: URLSearchParams, body?: any }} request
 */
export function matchRule(rules, request) {
  for (const rule of rules) {
    const match = rule.path.exec(request.path);
    if (!match || (rule.methods && !rule.methods.includes(request.method))) continue;
    if (Object.entries(rule.query ?? {}).some(([name, value]) => request.searchParams.get(name) !== value)) continue;
    const [read, write] = [rule.action].flat();
    return { rule, action: READ.includes(request.method) ? read : write ?? read, resources: rule.resources?.(match, request) ?? [] };
  }
  return null;
}

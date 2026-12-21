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

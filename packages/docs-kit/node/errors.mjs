/**
 * Collects a site's error codes from its source (todo/interactive_docs.md DX2): every
 * `new ApiError(status, 'code', 'message')` and `assert(condition, 'code', 'message'[, status])`
 * call with literal arguments. Hand-written hints (what to do) are merged in by the site config.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/** Split a call's argument text at top-level commas, honouring quotes and brackets. */
export function splitArgs(text) {
  const args = []; let depth = 0; let quote = null; let current = '';
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) { current += char; if (char === '\\') { current += text[++i] ?? ''; continue; } if (char === quote) quote = null; continue; }
    if (char === "'" || char === '"' || char === '`') { quote = char; current += char; continue; }
    if ('([{'.includes(char)) depth += 1;
    if (')]}'.includes(char)) { if (depth === 0) { args.push(current.trim()); return { args, end: i }; } depth -= 1; }
    if (char === ',' && depth === 0) { args.push(current.trim()); current = ''; continue; }
    current += char;
  }
  return { args, end: text.length };
}

const literal = arg => {
  const match = /^(['"])((?:\\.|(?!\1).)*)\1$/s.exec(arg || '');
  return match ? match[2].replace(/\\(.)/g, '$1') : null;
};
const templateText = arg => (/^`([^`]*)`$/.exec(arg || '')?.[1] || '').replace(/\$\{[^}]*\}/g, '…') || null;

/**
 * Error codes in a set of source files.
 * @param {string[]} files absolute paths
 * @returns {Map<string, { code: string, statuses: Set<number>, messages: string[], files: Set<string> }>}
 */
export function collectFromFiles(files, root = '') {
  const codes = new Map();
  const add = (code, status, message, file) => {
    if (!/^[a-z][a-z0-9_]{2,63}$/.test(code)) return;
    if (!codes.has(code)) codes.set(code, { code, statuses: new Set(), messages: [], files: new Set() });
    const record = codes.get(code);
    if (status) record.statuses.add(status);
    if (message && !record.messages.includes(message) && record.messages.length < 3) record.messages.push(message);
    record.files.add(file.replace(root, '').replace(/^\//, ''));
  };
  for (const file of files) {
    const text = readFileSync(file, 'utf8');
    for (const match of text.matchAll(/new ApiError\(|\bassert\(/g)) {
      const { args } = splitArgs(text.slice(match.index + match[0].length));
      if (match[0].startsWith('new')) {
        const status = Number(args[0]); const code = literal(args[1]);
        if (code && status >= 400 && status < 600) add(code, status, literal(args[2]) || templateText(args[2]), file);
      } else {
        const code = literal(args[1]);
        if (code) add(code, args[3] ? Number(args[3]) || null : 400, literal(args[2]) || templateText(args[2]), file);
      }
    }
  }
  return codes;
}

/** Source files under dir (recursively), skipping tests. */
export function sourceFiles(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.m?js$/.test(name) && !/\.test\.m?js$/.test(name)) out.push(path);
  }
  return out.sort();
}

/**
 * Error codes under the given source directories.
 * @param {string[]} dirs absolute paths
 * @param {string} [root] stripped from file names
 */
export function collectErrors(dirs, root) {
  return collectFromFiles(dirs.flatMap(sourceFiles), root);
}

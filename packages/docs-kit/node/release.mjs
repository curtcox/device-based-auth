/**
 * The kit's browser files: packages/docs-kit/src/*.js and kit.css, copied to a site's
 * frontend/docs-kit/ (current) and, with --release, to an immutable frontend/docs-kit/vX.Y.Z/
 * with an integrity list that siblings check when they vendor it (scripts/sync-docs-kit.mjs).
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

const SRC = new URL('../src/', import.meta.url);

/** The kit's browser files: name → content (tests excluded). */
export function browserFiles() {
  const dir = SRC.pathname;
  return new Map(readdirSync(dir).filter(name => /\.(js|css)$/.test(name) && !name.endsWith('.test.js')).sort().map(name => [name, readFileSync(join(dir, name), 'utf8')]));
}

const NODE = new URL('./', import.meta.url);
/** The Node modules a sibling needs to build pages, llms docs and run examples like DBA does. */
export const RELEASED_NODE_MODULES = ['examples.mjs', 'harness.mjs', 'llms.mjs', 'pages.mjs', 'reference.mjs'];

/**
 * The kit's released Node modules: "node/<name>" → content. In a release they sit beside the
 * browser files, so their imports of '../src/x.js' become '../x.js'.
 */
export function nodeFiles() {
  return new Map(RELEASED_NODE_MODULES.map(name => [`node/${name}`, readFileSync(join(NODE.pathname, name), 'utf8').replace(/(from\s+['"])\.\.\/src\//g, '$1../')]));
}

/** Everything a release holds besides integrity.json: the browser files and the Node modules. */
export const releaseFiles = () => new Map([...browserFiles(), ...nodeFiles()]);

/** sha384 subresource-integrity value of a string. */
export const sri = content => `sha384-${createHash('sha384').update(content).digest('base64')}`;

/**
 * The current copy for a site: path (relative to the repo) → content.
 * @param {string} root repo root
 * @param {string} [dir] where the site serves the kit from
 */
export function kitFiles(root, dir = 'frontend/docs-kit') {
  const files = new Map();
  for (const [name, content] of browserFiles()) files.set(`${dir}/${name}`, content);
  return files;
}

/** An integrity list for a release directory's files. */
export function integrity(files, version) {
  return { format: 'dba-docs-kit-integrity/1', version, files: Object.fromEntries([...files].map(([name, content]) => [name, sri(content)])) };
}

/** True when a release directory already exists (releases are immutable). */
export const released = (root, version, dir = 'frontend/docs-kit') => existsSync(join(root, dir, `v${version}`));

export const RELEASES_FORMAT = 'dba-docs-kit-releases/1';

/**
 * Check a vendored or downloaded release against its integrity list and, when given, the hash of
 * that list pinned in the publisher's releases.json.
 * @param {Map<string, string>} files name → content, integrity.json included
 * @param {string} version e.g. '1.0.0'
 * @param {string} [pinned] sha384 of integrity.json from releases.json
 * @returns {string[]} problems
 */
export function releaseProblems(files, version, pinned) {
  const problems = [];
  const listText = files.get('integrity.json');
  if (!listText) return ['integrity.json is missing'];
  if (pinned && sri(listText) !== pinned) problems.push('integrity.json does not match the hash pinned in releases.json');
  let list;
  try { list = JSON.parse(listText); } catch { return [...problems, 'integrity.json is not JSON']; }
  if (list.format !== 'dba-docs-kit-integrity/1' || list.version !== version) problems.push(`integrity.json is not the list for v${version}`);
  const names = new Set([...files.keys()].filter(name => name !== 'integrity.json'));
  for (const [name, hash] of Object.entries(list.files || {})) {
    if (!names.has(name)) problems.push(`${name} is missing`);
    else if (sri(files.get(name)) !== hash) problems.push(`${name} does not match its integrity hash`);
    names.delete(name);
  }
  for (const name of names) problems.push(`${name} is not in integrity.json`);
  return problems;
}

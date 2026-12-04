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

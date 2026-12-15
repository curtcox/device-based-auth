// Copies the sibling sites' docs manifests (dba-docs/1) into docs/sibling-manifests/, so cross-site
// links in DBA's docs are checked in CI without the network (todo/interactive_docs.md §7, Q6).
// Each shard is kept as its own file (head + entries), validated first; an ordinary commit, like
// the tool-catalog sync. From production by default, or from checkouts beside this one:
//   node scripts/sync-docs-manifests.mjs [--root ..] [--check]
// --check writes nothing and reports differences from the committed copies (for a nightly job).
import { readFileSync, writeFileSync, readdirSync, rmSync, mkdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { manifestProblems } from '../packages/docs-kit/src/manifest.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'docs/sibling-manifests');
// docs: where a checkout commits the files served under /docs/ (subetha's site build copies
// apps/site/docs-index/ there; hashbin and cronly serve frontend/docs/ as is).
const SITES = { hashbin: { origin: 'https://hashbin.org', repo: 'hashbin.org', docs: 'frontend/docs' }, cronly: { origin: 'https://cronly.org', repo: 'cronly', docs: 'frontend/docs' }, subetha: { origin: 'https://subetha.us', repo: 'subetha', docs: 'apps/site/docs-index' } };
const rootArg = process.argv.includes('--root') ? resolve(process.argv[process.argv.indexOf('--root') + 1]) : null;
const check = process.argv.includes('--check');

/** A manifest file of one site (a /docs/ path), from its checkout or from production. */
async function read(site, path) {
  if (rootArg) return JSON.parse(readFileSync(join(rootArg, SITES[site].repo, SITES[site].docs, path.replace(/^\/docs\//, '')), 'utf8'));
  const response = await fetch(`${SITES[site].origin}${path}`);
  if (!response.ok) throw new Error(`${SITES[site].origin}${path}: ${response.status}`);
  return response.json();
}

/**
 * One site's manifest files: name → content.
 * @param {string} site
 * @returns {Promise<Map<string, string>>}
 */
export async function siteManifests(site, reader = read) {
  const head = await reader(site, '/docs/manifest.json');
  const parts = head.shards ? await Promise.all(head.shards.map(path => reader(site, path))) : [head];
  const files = new Map();
  parts.forEach((part, index) => {
    const problems = manifestProblems(part);
    if (part.site !== site) problems.push(`site is ${part.site}, expected ${site}`);
    if (problems.length) throw new Error(`${site} manifest part ${index + 1}:\n  ${problems.slice(0, 20).join('\n  ')}`);
    files.set(`${site}-${index + 1}.json`, `${JSON.stringify(part)}\n`);
  });
  return files;
}

async function main() {
  let failed = false;
  for (const site of Object.keys(SITES)) {
    let files;
    try { files = await siteManifests(site); } catch (error) { console.error(`${site}: ${error.message}`); failed = true; continue; }
    const current = existsSync(OUT) ? readdirSync(OUT).filter(name => name.startsWith(`${site}-`)) : [];
    const changed = current.length !== files.size || [...files].some(([name, content]) => !existsSync(join(OUT, name)) || readFileSync(join(OUT, name), 'utf8') !== content);
    if (check) { if (changed) { console.log(`${site}: production differs from docs/sibling-manifests (run node scripts/sync-docs-manifests.mjs)`); } else console.log(`${site}: up to date`); continue; }
    mkdirSync(OUT, { recursive: true });
    for (const name of current) rmSync(join(OUT, name));
    for (const [name, content] of files) writeFileSync(join(OUT, name), content);
    console.log(`${site}: ${files.size} manifest file(s) copied`);
  }
  // --check only reports: a sibling that changed must not fail anyone's build (§7).
  return failed && !check ? 1 : 0;
}

if (import.meta.url === `file://${process.argv[1]}`) process.exitCode = await main();

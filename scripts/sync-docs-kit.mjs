// Vendors a released docs kit into a site (todo/interactive_docs.md §8, DX6), checking every file
// against the release's integrity list and that list against the hash pinned in DBA's
// releases.json. Run from a sibling repo, reading a DBA checkout beside it or production:
//   node ../device-based-auth/scripts/sync-docs-kit.mjs --version 1.0.0 [--to frontend/docs-kit]
//        [--from ../device-based-auth | --from https://devicebasedauth.org]
import { mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { releaseProblems } from '../packages/docs-kit/node/release.mjs';

const arg = (name, fallback) => { const index = process.argv.indexOf(`--${name}`); return index > 0 ? process.argv[index + 1] : fallback; };
const version = arg('version');
const from = arg('from', 'https://devicebasedauth.org');
const to = resolve(arg('to', 'frontend/docs-kit'));
if (!/^\d+\.\d+\.\d+$/.test(version || '')) { console.error('--version X.Y.Z is required'); process.exit(1); }

/** Read a file of the publisher's frontend/docs-kit/, from a checkout or over HTTPS. */
async function read(path) {
  if (/^https:\/\//.test(from)) {
    const response = await fetch(`${from}/docs-kit/${path}`);
    if (!response.ok) throw new Error(`${from}/docs-kit/${path}: ${response.status}`);
    return response.text();
  }
  return readFileSync(join(resolve(from), 'frontend/docs-kit', path), 'utf8');
}

const releases = JSON.parse(await read('releases.json'));
const pinned = releases.releases?.[`v${version}`];
if (!pinned) { console.error(`v${version} is not a released docs kit (releases: ${Object.keys(releases.releases || {}).join(', ')})`); process.exit(1); }
const list = JSON.parse(await read(`v${version}/integrity.json`));
const files = new Map([['integrity.json', await read(`v${version}/integrity.json`)]]);
for (const name of Object.keys(list.files || {})) files.set(name, await read(`v${version}/${name}`));
const problems = releaseProblems(files, version, pinned);
if (problems.length) { console.error(`docs kit v${version} failed its checks:\n  ${problems.join('\n  ')}`); process.exit(1); }
// Replace the vendored copy entirely, so no file of an older release lingers.
if (existsSync(to)) for (const name of readdirSync(to)) rmSync(join(to, name), { recursive: true, force: true });
mkdirSync(to, { recursive: true });
for (const [name, content] of files) { mkdirSync(dirname(join(to, name)), { recursive: true }); writeFileSync(join(to, name), content); }
console.log(`vendored docs kit v${version} into ${to} (${files.size - 1} files, integrity checked)`);

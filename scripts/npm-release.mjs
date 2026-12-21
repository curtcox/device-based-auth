#!/usr/bin/env node
// Releasing the npm packages (docs/ops/deployment.md §6; ^npm-trusted-publishing):
//
//   node scripts/npm-release.mjs check [--strict]   fail when a package's files differ from the
//                                                   release npm holds under the same version
//   node scripts/npm-release.mjs pack DIR           pack each version npm does not hold, in the
//                                                   order they must be published, install them in an
//                                                   empty folder and run the CLI from there
//
// A published version can never be changed, so sources that moved on without a new version would
// never reach anyone. `check` runs in CI; when npm cannot be reached it says so and passes, unless
// --strict. .github/workflows/publish-npm.yml publishes what `pack` leaves in DIR.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REGISTRY = 'https://registry.npmjs.org';
// The CLI pins an exact verifier, so that is published first.
export const PACKAGES = ['verify', 'cli'];

const run = (command, args, options = {}) => execFileSync(command, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], ...options });
export const manifestOf = name => JSON.parse(readFileSync(join(ROOT, `packages/${name}/package.json`), 'utf8'));

/** Every file under `dir`, by its path there. */
function filesIn(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile());
  return new Map(files.map(entry => { const path = join(entry.parentPath, entry.name); return [relative(dir, path), readFileSync(path, 'utf8')]; }));
}

/** The paths that differ between a published package and this one, both as filesIn() gives them. */
export function changedFiles(published, local) {
  return [...new Set([...published.keys(), ...local.keys()])].filter(path => published.get(path) !== local.get(path)).sort();
}

/** Pack a package into `dir` as npm would publish it; its tarball's path. */
function pack(name, dir) {
  const [file] = run('npm', ['pack', `./packages/${name}`, '--pack-destination', dir, '--silent']).trim().split('\n').slice(-1);
  return join(dir, file);
}

/** The files inside a package tarball. */
function unpack(tarball, dir) {
  mkdirSync(dir, { recursive: true });
  run('tar', ['-xzf', tarball, '-C', dir]);
  return filesIn(join(dir, 'package'));
}

/** The tarball npm holds for this exact version, or null when it was never published. */
export async function publishedTarball({ name, version }, fetcher = fetch) {
  const response = await fetcher(`${REGISTRY}/${name.replace('/', '%2f')}`, { signal: AbortSignal.timeout(20_000) });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`npm answered ${response.status} for ${name}`);
  const url = (await response.json()).versions?.[version]?.dist?.tarball;
  if (!url) return null;
  const tarball = await fetcher(url, { signal: AbortSignal.timeout(20_000) });
  if (!tarball.ok) throw new Error(`npm answered ${tarball.status} for ${url}`);
  return Buffer.from(await tarball.arrayBuffer());
}

/** How a package here compares with npm: { name, version, state: 'new' | 'same' | 'changed', changed }. */
async function compare(folder, dir) {
  const { name, version } = manifestOf(folder);
  const bytes = await publishedTarball({ name, version });
  if (!bytes) return { name, version, state: 'new', changed: [] };
  const theirs = join(dir, `${folder}-published.tgz`);
  writeFileSync(theirs, bytes);
  const changed = changedFiles(unpack(theirs, join(dir, `${folder}-published`)), unpack(pack(folder, dir), join(dir, `${folder}-local`)));
  return { name, version, state: changed.length ? 'changed' : 'same', changed };
}

async function check({ strict }) {
  const dir = mkdtempSync(join(tmpdir(), 'dba-npm-'));
  try {
    const results = await Promise.all(PACKAGES.map(folder => compare(folder, dir)));
    for (const { name, version, state, changed } of results) {
      const text = { new: 'is not on npm yet: the next release', same: 'is on npm as it is here', changed: `is on npm with other contents (${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ` and ${changed.length - 5} more` : ''}). Bump its version, and the CLI's pin for the verifier` }[state];
      console.log(`${state === 'changed' ? '✗' : '✓'} ${name} ${version} ${text}.`);
    }
    return results.some(r => r.state === 'changed') ? 1 : 0;
  } catch (error) {
    console.log(`npm could not be compared: ${error.message}`);
    return strict ? 1 : 0;
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** Pack what is to be published into `out`, numbered in order, and prove the CLI runs from it. */
async function packRelease(out) {
  mkdirSync(out, { recursive: true });
  const due = [];
  for (const folder of PACKAGES) if (!await publishedTarball(manifestOf(folder))) due.push(folder);
  if (!due.length) throw new Error('Every version is on npm already: bump the one to release');
  const tarballs = due.map(folder => pack(folder, out));
  const dir = mkdtempSync(join(tmpdir(), 'dba-npm-try-'));
  try {
    writeFileSync(join(dir, 'package.json'), '{"private":true}');
    run('npm', ['install', '--no-audit', '--no-fund', '--ignore-scripts', ...tarballs], { cwd: dir });
    if (due.includes('cli')) run(process.execPath, [join(dir, 'node_modules/@devicebasedauth/cli/dba.js'), 'help'], { cwd: dir });
  } finally { rmSync(dir, { recursive: true, force: true }); }
  writeFileSync(join(out, 'order.txt'), `${tarballs.map(path => relative(out, path)).join('\n')}\n`);
  console.log(`To publish, in order: ${tarballs.map(path => relative(out, path)).join(', ')}`);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, dir] = process.argv.slice(2);
  if (command === 'check') process.exitCode = await check({ strict: process.argv.includes('--strict') });
  else if (command === 'pack' && dir) process.exitCode = await packRelease(resolve(dir));
  else { console.error('Usage: node scripts/npm-release.mjs check [--strict] | pack DIR'); process.exitCode = 1; }
}

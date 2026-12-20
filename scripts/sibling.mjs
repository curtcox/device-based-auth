#!/usr/bin/env node
// Changing a sibling repository (hashbin.org, cronly, subetha) from here, safely
// (docs/ops/build-guards.md, problems 1–3; ^sibling-clean-clone, ^push-guard, ^pin-ordering):
//
//   node scripts/sibling.mjs clone cronly [DIR]       a fresh clone of GitHub main, never a local checkout
//   node scripts/sibling.mjs push DIR --expect N      push to GitHub main only the N commits made in DIR
//   node scripts/sibling.mjs pin cronly SHA|DIR       move CI's joined-stack pin, once the commit is on GitHub main
//   node scripts/sibling.mjs pins [--strict]          each pin against its sibling's GitHub main
//
// DBA_SIBLING_REMOTE_BASE replaces https://github.com/curtcox/ (the tests use local bare repositories).
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SIBLINGS = { 'hashbin.org': 'hashbin_ref', cronly: 'cronly_ref', subetha: 'subetha_ref' };
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const CI = join(ROOT, '.github/workflows/ci.yml');
const remoteBase = () => process.env.DBA_SIBLING_REMOTE_BASE || 'https://github.com/curtcox/';
export const remoteFor = name => `${remoteBase()}${name}.git`;

const git = (dir, ...args) => execFileSync('git', dir ? ['-C', dir, ...args] : args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const known = name => { if (!SIBLINGS[name]) throw new Error(`Unknown sibling ${name}: one of ${Object.keys(SIBLINGS).join(', ')}`); return name; };

/** The sibling a clone belongs to, from its origin; refuses an origin that is not the sibling's own remote (a local checkout, say). */
export function siblingOf(dir) {
  const url = git(dir, 'remote', 'get-url', 'origin');
  const name = Object.keys(SIBLINGS).find(candidate => url === remoteFor(candidate) || url === remoteFor(candidate).replace(/\.git$/, ''));
  if (!name) throw new Error(`${dir} has origin ${url}, not a sibling's own repository (${remoteBase()}…). Make it with \`node scripts/sibling.mjs clone NAME\`.`);
  return name;
}

/** Clones sibling `name` from its remote's main into `dir` (default: a new temporary directory); returns the directory. */
export function clone(name, dir = join(mkdtempSync(join(tmpdir(), 'dba-sibling-')), known(name))) {
  known(name);
  git(null, 'clone', '--quiet', '--branch', 'main', remoteFor(name), dir);
  git(dir, 'config', 'dba.base', git(dir, 'rev-parse', 'HEAD'));
  return dir;
}

/**
 * What a push of `dir` would send, checked: origin must be the sibling's remote, the tree clean, the
 * remote's current main inside HEAD, and exactly `expect` new commits (so a commit carried in from
 * elsewhere, like an unpushed commit of a local checkout, is refused).
 */
export function planPush(dir, expect) {
  const name = siblingOf(dir);
  if (!Number.isInteger(expect) || expect < 1) throw new Error('Say how many commits you made: --expect N');
  if (git(dir, 'status', '--porcelain')) throw new Error(`${dir} has uncommitted changes`);
  git(dir, 'fetch', '--quiet', 'origin', 'main');
  const main = git(dir, 'rev-parse', 'FETCH_HEAD');
  try { git(dir, 'merge-base', '--is-ancestor', main, 'HEAD'); }
  catch { throw new Error(`${name}'s main has moved on (${main.slice(0, 7)}): \`git -C ${dir} pull --rebase origin main\`, check the result, then push again`); }
  const commits = git(dir, 'log', '--format=%h %an: %s', `${main}..HEAD`).split('\n').filter(Boolean);
  if (commits.length !== expect) throw new Error(`Expected ${expect} new commit(s) on ${name}, found ${commits.length}:\n  ${commits.join('\n  ') || '(none)'}\nPush only what you made: drop the others (git rebase -i is not available here; use git rebase --onto).`);
  return { name, main, head: git(dir, 'rev-parse', 'HEAD'), commits };
}

/** Pushes `dir` to its sibling's main after planPush; returns the plan. */
export function push(dir, expect) {
  const plan = planPush(dir, expect);
  git(dir, 'push', '--quiet', 'origin', 'HEAD:main');
  return plan;
}

/** The pins in ci.yml text: { 'hashbin.org': sha, … }. */
export function readPins(text) {
  return Object.fromEntries(Object.entries(SIBLINGS).map(([name, key]) => {
    const match = text.match(new RegExp(`^\\s*${key}:\\s*([0-9a-f]{40})\\s*$`, 'm'));
    if (!match) throw new Error(`No ${key}: <40-hex sha> in .github/workflows/ci.yml`);
    return [name, match[1]];
  }));
}

/** ci.yml text with sibling `name` pinned at `sha`. */
export function writePin(text, name, sha) {
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`Pin a full commit id, not ${sha}`);
  readPins(text);
  return text.replace(new RegExp(`^(\\s*${SIBLINGS[known(name)]}:\\s*)[0-9a-f]{40}`, 'm'), `$1${sha}`);
}

/** Where `sha` stands against the sibling's remote main: { main, onMain, behind }. Fetches into a scratch repository. */
export function standing(name, sha) {
  const dir = mkdtempSync(join(tmpdir(), 'dba-pin-'));
  git(null, 'init', '--quiet', '--bare', dir);
  git(dir, 'fetch', '--quiet', '--filter=blob:none', remoteFor(known(name)), 'main');
  const main = git(dir, 'rev-parse', 'FETCH_HEAD');
  let onMain = false;
  try { git(dir, 'cat-file', '-e', `${sha}^{commit}`); git(dir, 'merge-base', '--is-ancestor', sha, main); onMain = true; } catch { /* not on main */ }
  return { main, onMain, behind: onMain ? Number(git(dir, 'rev-list', '--count', `${sha}..${main}`)) : null };
}

/** Moves CI's pin for `name` to `target` (a commit id or a clone directory), refusing a commit not on the sibling's main. */
export function pin(name, target, ciPath = CI) {
  const sha = /^[0-9a-f]{40}$/.test(target) ? target : git(target, 'rev-parse', 'HEAD');
  const { onMain } = standing(name, sha);
  if (!onMain) throw new Error(`${sha.slice(0, 7)} is not on ${name}'s main: push it first (node scripts/sibling.mjs push DIR --expect N), then pin it`);
  writeFileSync(ciPath, writePin(readFileSync(ciPath, 'utf8'), name, sha));
  return sha;
}

/** Each pin's standing; `problems` lists pins not on main (always) and pins behind main (with strict). */
export function report(ciPath = CI, { strict = false } = {}) {
  const lines = []; const problems = [];
  for (const [name, sha] of Object.entries(readPins(readFileSync(ciPath, 'utf8')))) {
    const { main, onMain, behind } = standing(name, sha);
    const state = !onMain ? `NOT on main (${main.slice(0, 7)})` : behind ? `${behind} commit(s) behind main (${main.slice(0, 7)})` : 'current';
    lines.push(`${name.padEnd(12)} ${sha.slice(0, 7)} ${state}`);
    if (!onMain || (strict && behind)) problems.push(name);
  }
  return { lines, problems };
}

async function main(argv) {
  const [command, ...rest] = argv;
  const option = flag => { const i = rest.indexOf(flag); return i >= 0 ? rest.splice(i, 2)[1] : undefined; };
  if (command === 'clone') { console.log(clone(rest[0], rest[1])); return 0; }
  if (command === 'push') {
    const expect = Number(option('--expect'));
    const plan = push(rest[0], expect);
    console.log(`Pushed ${plan.commits.length} commit(s) to ${plan.name} main (${plan.main.slice(0, 7)}..${plan.head.slice(0, 7)}):\n  ${plan.commits.join('\n  ')}\nNext: node scripts/sibling.mjs pin ${plan.name} ${plan.head}`);
    return 0;
  }
  if (command === 'pin') { console.log(`Pinned ${rest[0]} at ${pin(rest[0], rest[1])} in .github/workflows/ci.yml`); return 0; }
  if (command === 'pins') {
    const { lines, problems } = report(CI, { strict: rest.includes('--strict') });
    console.log(lines.join('\n'));
    return problems.length ? 1 : 0;
  }
  console.log(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 9).map(line => line.replace(/^\/\/ ?/, '')).join('\n'));
  return command && command !== '--help' ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }, error => { console.error(`sibling: ${error.message}`); process.exitCode = 1; });
}

#!/usr/bin/env node
/**
 * Every browser test, side by side: `npm run test:e2e:groups [-- --groups 4]` (^fast-checks). The local
 * Worker answers one request at a time, so more Playwright workers on one server only wait for it;
 * here each group of spec files has a server, storage and ports of its own. Groups are balanced by how long
 * each file took last time (kept in node_modules/.cache), by its size the first time.
 */
import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SPECS = 'frontend/tests';
const CACHE = join(ROOT, 'node_modules/.cache/dba-e2e');
const FIRST_PORT = 8900;
const PORTS_APART = 20;
const UNITS = { ms: 0.001, s: 1, m: 60 };

/** Put each file, slowest first, in the group with the least to do. `cost`: file → seconds. */
export function balance(cost, count) {
  const groups = Array.from({ length: count }, () => ({ total: 0, files: [] }));
  for (const [file, seconds] of Object.entries(cost).sort((a, b) => b[1] - a[1])) {
    const least = groups.reduce((a, b) => (b.total < a.total ? b : a));
    least.total += seconds; least.files.push(file);
  }
  return groups.map(group => group.files).filter(files => files.length);
}

/** Seconds spent in each spec file, from the lines of Playwright's list reporter. */
export function timesIn(output) {
  const times = {};
  for (const [, file, number, unit] of output.matchAll(/› (?:\S*\/)?([\w.-]+\.spec\.js):\d+:\d+ .*\(([\d.]+)(ms|s|m)\)$/gm)) times[file] = (times[file] ?? 0) + number * UNITS[unit];
  return times;
}

function costs() {
  let known = {};
  try { known = JSON.parse(readFileSync(join(CACHE, 'times.json'), 'utf8')); } catch { /* the first run */ }
  return Object.fromEntries(readdirSync(join(ROOT, SPECS)).filter(name => name.endsWith('.spec.js')).map(name => [name, known[name] ?? statSync(join(ROOT, SPECS, name)).size / 400]));
}

/** Run one group; resolves to { code, output }. Its log is written whole when it ends. */
function run(files, index) {
  const child = spawn('npx', ['playwright', 'test', '--trace', 'off', '--output', join(CACHE, `results-${index}`), ...files.map(file => `${SPECS}/${file}`)],
    { cwd: ROOT, env: { ...process.env, DBA_E2E_PORT: String(FIRST_PORT + index * PORTS_APART) } });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { output += data; });
  return new Promise(resolve => child.on('close', code => { writeFileSync(join(CACHE, `group-${index}.log`), output); resolve({ code, output }); }));
}

async function main(args) {
  const at = args.indexOf('--groups');
  const count = at < 0 ? Math.min(4, availableParallelism()) : Number(args[at + 1]);
  if (!Number.isInteger(count) || count < 1) { console.error('--groups takes a whole number from 1'); return 2; }
  mkdirSync(CACHE, { recursive: true });
  const cost = costs();
  const results = await Promise.all(balance(cost, count).map(run));
  results.forEach(({ code, output }, index) => {
    // A group that passed says so in a line; one that did not shows what Playwright said after its list.
    const summary = output.match(/^ +\d+ passed.*$/m)?.[0].trim() ?? 'nothing passed';
    console.log(`group ${index + 1}: ${code ? 'FAILED' : 'ok'}, ${summary}`);
    if (code) console.log(output.replace(/^ +[✓-] .*\n/gm, ''));
  });
  if (results.every(({ code }) => code === 0)) writeFileSync(join(CACHE, 'times.json'), JSON.stringify(Object.assign({}, ...results.map(({ output }) => timesIn(output)))));
  return results.some(({ code }) => code !== 0) ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));

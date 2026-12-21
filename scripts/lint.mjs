#!/usr/bin/env node
/**
 * `npm run lint`: ESLint over the repository, with the ratcheted checks of scripts/lint-ratchet.mjs
 * held to scripts/lint-baseline.json instead of failing outright.
 *
 *   node scripts/lint.mjs                      lint; fail on any error or a ratchet count that rose
 *   node scripts/lint.mjs --update-baseline    lower baseline entries after removing violations
 *   node scripts/lint.mjs --write-baseline     record current counts for a check not yet in the
 *                                              baseline (only when adopting a new check)
 *
 * Writes the ratchet totals to $GITHUB_STEP_SUMMARY when set, so a CI run shows them.
 */
import { readFileSync, writeFileSync, appendFileSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { ESLint } from 'eslint';
import { BASELINE_PATH, UPDATE_HINT, CHECKS, countRatcheted, compare, tighten, totals, cloneResults, JSCPD_PATHS, JSCPD_IGNORE, JSCPD_MIN_TOKENS } from './lint-ratchet.mjs';

const PATTERNS = ['src', 'packages', 'scripts', 'spec', 'docs/samples', 'docs/examples', 'frontend/js', 'frontend/tests', 'playwright.config.js', 'test-utils'];
const root = process.cwd();

function readBaseline() {
  const { checks } = JSON.parse(readFileSync(BASELINE_PATH, 'utf8'));
  return checks;
}

function writeBaseline(checks) {
  const sorted = Object.fromEntries(Object.entries(checks).map(([name, files]) => [name, Object.fromEntries(Object.entries(files).sort())]));
  writeFileSync(BASELINE_PATH, `${JSON.stringify({
    comment: 'Lint violations present when each check arrived. Counts may only fall; after removing some, run: npm run lint -- --update-baseline. See scripts/lint-ratchet.mjs.',
    checks: sorted,
  }, null, 2)}\n`);
}

/** Run jscpd (pinned in package.json) and return its clones as ESLint-shaped results. */
function duplication() {
  // Tracked files only, so an untracked scratch file cannot change the count.
  const tracked = execFileSync('git', ['ls-files', '--', ...JSCPD_PATHS.flatMap(p => [`${p}/*.js`, `${p}/*.mjs`])], { encoding: 'utf8' }).trim().split('\n');
  const out = mkdtempSync(path.join(os.tmpdir(), 'jscpd-'));
  try {
    execFileSync(path.join(root, 'node_modules/.bin/jscpd'), ['--min-tokens', String(JSCPD_MIN_TOKENS), '--format', 'javascript', '--reporters', 'json', '--output', out, '--silent', '--ignore', JSCPD_IGNORE.join(','), ...tracked], { stdio: ['ignore', 'ignore', 'inherit'] });
    return cloneResults(JSON.parse(readFileSync(path.join(out, 'jscpd-report.json'), 'utf8')));
  } finally { rmSync(out, { recursive: true, force: true }); }
}

async function main(argv) {
  const eslint = new ESLint({ extensions: ['.js', '.mjs'], errorOnUnmatchedPattern: false });
  const raw = await eslint.lintFiles(PATTERNS);
  const relative = raw.map(r => ({ ...r, filePath: path.relative(root, r.filePath) }));
  const { counts, results } = countRatcheted([...relative, ...duplication()]);
  const baseline = readBaseline();

  if (argv.includes('--update-baseline')) {
    writeBaseline(tighten(counts, baseline));
    console.log(`Lowered ${BASELINE_PATH}.`);
  } else if (argv.includes('--write-baseline')) {
    const next = { ...baseline };
    for (const { name } of CHECKS) if (!(name in baseline)) next[name] = counts[name];
    writeBaseline(next);
    console.log(`Recorded new checks in ${BASELINE_PATH}; existing entries are unchanged.`);
  }

  const formatter = await eslint.loadFormatter('stylish');
  const output = formatter.format(results.filter(r => r.messages.length).map(r => ({ ...r, filePath: path.join(root, r.filePath) })));
  if (output) console.log(output);

  const { grew, fell } = compare(counts, readBaseline());
  for (const item of grew) console.error(`✗ ${item.file}: ${item.now} ${item.check} violation(s), baseline ${item.allowed}. Remove the new ones (run eslint on the file to see them).`);
  for (const item of fell) console.error(`✗ ${item.file}: ${item.now} ${item.check} violation(s), baseline ${item.allowed}. Lock in the improvement: ${UPDATE_HINT}`);
  const summary = Object.entries(totals(counts)).map(([name, n]) => `${name}: ${n}`).join(', ');
  console.log(`Lint ratchet: ${summary}`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Lint ratchet\n\n${Object.entries(totals(counts)).map(([name, n]) => `- ${name}: ${n}`).join('\n')}\n`);

  const errors = results.reduce((n, r) => n + r.errorCount, 0);
  return errors || grew.length || fell.length ? 1 : 0;
}

process.exitCode = await main(process.argv.slice(2));

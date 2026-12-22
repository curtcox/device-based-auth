#!/usr/bin/env node
/**
 * Circular import check (^no-import-cycles): builds the static relative import graph across tracked
 * JS modules (src/, packages/, scripts/, frontend/js/) and reports any strongly connected component
 * of two or more files (or a self-import). Runs in the unit test suite (`scripts/import-cycles.test.js`),
 * using espree and estraverse, which ESLint installs.
 *
 *   node scripts/import-cycles.mjs     list cycles; exit 1 when there are any
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const espree = require('espree');
const estraverse = require('estraverse');

const SCANNED = ['src', 'packages', 'scripts', 'frontend/js'];
const SKIP_PREFIX = ['src/vendor/', 'packages/plugin/dist/'];
const TEST_FILE = /\.(test|spec)\.m?js$/;

function resolveRelative(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.normalize(path.join(path.dirname(from), spec));
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, path.join(base, 'index.js')]) {
    if (existsSync(candidate) && /\.m?js$/.test(candidate)) return candidate;
  }
  return null;
}

function importsOf(file) {
  // A file that does not parse throws: skipping it would hide its cycles.
  const ast = espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' });
  const targets = new Set();
  estraverse.traverse(ast, {
    enter(node) {
      const hasSource = node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportNamedDeclaration';
      if (hasSource && node.source?.type === 'Literal') {
        const target = resolveRelative(file, node.source.value);
        if (target) targets.add(target);
      }
    },
    fallback: 'iteration',
  });
  return [...targets];
}

/** Strongly connected components with a cycle (two or more nodes, or a self-edge), sorted. */
export function cyclesInGraph(graph) {
  let next = 0;
  const index = new Map();
  const low = new Map();
  const stack = [];
  const onStack = new Set();
  const cycles = [];

  function visit(node) {
    index.set(node, next); low.set(node, next); next += 1;
    stack.push(node); onStack.add(node);
    for (const dep of graph.get(node) ?? []) {
      if (!index.has(dep)) { visit(dep); low.set(node, Math.min(low.get(node), low.get(dep))); }
      else if (onStack.has(dep)) low.set(node, Math.min(low.get(node), index.get(dep)));
    }
    if (low.get(node) !== index.get(node)) return;
    const scc = [];
    for (let top = ''; top !== node;) { top = stack.pop(); onStack.delete(top); scc.push(top); }
    if (scc.length > 1 || (graph.get(node) ?? []).includes(node)) cycles.push(scc.sort());
  }

  for (const node of [...graph.keys()].sort()) if (!index.has(node)) visit(node);
  return cycles;
}

/** All circular import groups among `files`. */
export function findCycles(files) {
  const graph = new Map(files.map(file => [file, importsOf(file)]));
  return cyclesInGraph(graph);
}

/** Tracked non-test JS modules under src/, packages/, scripts/ and frontend/js/. */
export function trackedFiles() {
  return execFileSync('git', ['ls-files', '--', ...SCANNED.flatMap(d => [`${d}/*.js`, `${d}/*.mjs`])], { encoding: 'utf8' })
    .trim().split('\n')
    .filter(f => f && !TEST_FILE.test(f) && !SKIP_PREFIX.some(p => f.startsWith(p)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const cycles = findCycles(trackedFiles());
  for (const group of cycles) console.log(group.join(' <-> '));
  console.error(`${cycles.length} import cycle(s)`);
  process.exitCode = cycles.length ? 1 : 0;
}

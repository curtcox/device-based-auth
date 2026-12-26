#!/usr/bin/env node
/**
 * Small helpers written out more than once (^copied-helpers): top-level functions and patterns that
 * are the same in two files, whatever they are called. jscpd (npm run lint) finds copies of 70
 * tokens and more; a one-line helper is shorter, and a rule copied seven times is changed in six.
 * A function that uses something of its own file is not a copy, even when the text is the same.
 *
 *   node scripts/copied-helpers.mjs     list them; exit 1 when there are any
 */
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const espree = require('espree');
const estraverse = require('estraverse');

/** What can share a module: the Worker with the pages and scripts, the CLI, which is published by itself, and all tests with their helpers. */
export const SCOPES = [
  { name: 'the service', dirs: ['src', 'frontend/js', 'scripts'], tests: false },
  { name: 'the CLI', dirs: ['packages/cli'], tests: false },
  { name: 'the tests', dirs: ['src', 'frontend', 'packages', 'scripts', 'spec', 'test-utils'], tests: true }
];
const TEST_CODE = /\.(test|spec)\.m?js$|^(test-utils|frontend\/tests)\//;
/** Shorter than this, sharing costs more to read than it saves. */
const MIN_FUNCTION = 40;
const MIN_PATTERN = 16;
/** The same text by chance: two rules that may change apart. */
const EXEMPT = new Set([
  // A claim's name in the ISO mdoc and SD-JWT formats, and a tool's name in MCP.
  'src/services/digital-credentials.js CLAIM_NAME_RE'
]);
const POSITIONS = new Set(['start', 'end', 'loc', 'range', 'raw']);
const shape = node => JSON.stringify(node, (key, value) => POSITIONS.has(key) ? undefined : typeof value === 'bigint' ? String(value) : value);

/** The functions and patterns a module declares at its top level: [{ name, node }]. */
function helpers(ast) {
  return ast.body.map(node => node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node).flatMap(node => {
    if (node.type === 'FunctionDeclaration') return [{ name: node.id.name, node }];
    if (node.type !== 'VariableDeclaration') return [];
    return node.declarations.filter(d => d.id.type === 'Identifier' && (d.init?.type === 'ArrowFunctionExpression' || d.init?.regex)).map(d => ({ name: d.id.name, node: d.init }));
  });
}

/** Names declared at the module's top level, imports aside: a function using one belongs to its file. */
function ownNames(ast) {
  const names = new Set();
  for (const { name } of helpers(ast)) names.add(name);
  for (const node of ast.body) {
    const d = node.type === 'ExportNamedDeclaration' ? node.declaration : node;
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) if (v.id.type === 'Identifier') names.add(v.id.name);
    if (d?.type === 'ClassDeclaration') names.add(d.id.name);
  }
  return names;
}

function usesOwn(node, name, own) {
  let found = false;
  estraverse.traverse(node, { fallback: 'iteration', enter(n, parent) {
    const isProperty = (parent?.type === 'MemberExpression' && parent.property === n && !parent.computed) || (parent?.type === 'Property' && parent.key === n && !parent.shorthand && !parent.computed);
    if (n.type === 'Identifier' && n.name !== name && !isProperty && own.has(n.name)) { found = true; this.break(); }
  } });
  return found;
}

/** Groups of the same helper: [['file name', …], …]. `sources` is [[file, code], …]. */
export function copies(sources) {
  const groups = new Map();
  for (const [file, code] of sources) {
    const text = code.replace(/^#!.*/, '');
    const ast = espree.parse(text, { ecmaVersion: 'latest', sourceType: 'module' });
    const own = ownNames(ast);
    for (const { name, node } of helpers(ast)) {
      if (EXEMPT.has(`${file} ${name}`)) continue;
      const pattern = node.regex;
      if (pattern ? pattern.pattern.length < MIN_PATTERN : node.end - node.start < MIN_FUNCTION || usesOwn(node, name, own)) continue;
      const key = pattern ? shape(pattern) : shape({ async: node.async, params: node.params, body: node.body });
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(`${file} ${name}`);
    }
  }
  return [...groups.values()].filter(group => group.length > 1);
}

export function helperSources({ dirs, tests }) {
  return execFileSync('git', ['ls-files', '--', ...dirs.flatMap(d => [`${d}/*.js`, `${d}/*.mjs`])], { encoding: 'utf8' }).trim().split('\n')
    .filter(f => TEST_CODE.test(f) === tests && !/^(src|packages\/cli)\/vendor\//.test(f)).map(f => [f, readFileSync(f, 'utf8')]);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const found = SCOPES.flatMap(scope => copies(helperSources(scope)));
  for (const group of found) console.log(group.join('\n  = '));
  process.exitCode = found.length ? 1 : 0;
}

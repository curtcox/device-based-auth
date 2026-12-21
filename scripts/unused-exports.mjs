#!/usr/bin/env node
/**
 * Exports in src/ that no other file imports (^unused-exports). Reads every tracked JavaScript file
 * that could import from src/ (the Worker, its tests, scripts, packages' tests, samples) and
 * resolves each relative import to a file, then lists the names a src/ module exports that nothing
 * imports. A namespace import (`import * as m`), `export *` or a literal dynamic `import()` counts
 * as using every export of its target. Entry points the platform loads are exempt (ENTRY_EXPORTS).
 *
 *   node scripts/unused-exports.mjs     list them; exit 1 when there are any
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const espree = require('espree');
const estraverse = require('estraverse');

/**
 * Exports something other than an import uses: the Worker entry (wrangler.toml main and its Durable
 * Object classes), and the time units, which are a vocabulary kept whole.
 */
export const ENTRY_EXPORTS = { 'src/index.js': ['*'], 'src/utils/time.js': ['*'] };

const SCANNED = ['src', 'scripts', 'test-utils', 'packages', 'docs/samples', 'docs/examples', 'spec', 'frontend/tests', 'frontend/js'];

function parse(file) {
  try { return espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }); } catch { return null; }
}

function resolve(from, spec) {
  if (!spec.startsWith('.')) return null;
  const base = path.normalize(path.join(path.dirname(from), spec));
  for (const candidate of [base, `${base}.js`, `${base}.mjs`, path.join(base, 'index.js')]) if (existsSync(candidate) && /\.m?js$/.test(candidate)) return candidate;
  return null;
}

const nameOf = node => node.name ?? node.value;
const literalSource = node => node?.type === 'Literal' ? node.value
  : node?.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0].value.cooked : null;
const importedName = s => s.type === 'ImportSpecifier' ? nameOf(s.imported) : s.type === 'ImportDefaultSpecifier' ? 'default' : '*';

/** What one module node imports (`use(target, name)`) and exports (`own(name)`), by node type. */
const VISIT = {
  ImportDeclaration: (node, { target, use }) => { for (const s of node.specifiers) use(target(node.source), importedName(s)); },
  ExportAllDeclaration: (node, { target, use }) => use(target(node.source), '*'),
  ImportExpression: (node, { target, use }) => use(target(node.source), '*'),
  ExportDefaultDeclaration: (node, { own }) => own('default'),
  ExportNamedDeclaration(node, { target, use, own }) {
    for (const s of node.specifiers) {
      if (node.source) use(target(node.source), nameOf(s.local));
      own(nameOf(s.exported));
    }
    const d = node.declaration;
    if (d?.id) own(d.id.name);
    if (d?.type === 'VariableDeclaration') for (const v of d.declarations) for (const name of bound(v.id)) own(name);
  },
};

/** Names each src/ file exports that no import, `export *`, namespace or dynamic import uses. */
export function analyse(files) {
  const exported = new Map(); // file -> Set(name)
  const used = new Map(); // file -> Set(name | '*')
  const use = (file, name) => { if (!file) return; if (!used.has(file)) used.set(file, new Set()); used.get(file).add(name); };
  for (const file of files) {
    const ast = parse(file);
    if (!ast) continue;
    const names = new Set();
    const context = { use, own: name => names.add(name), target: source => { const spec = literalSource(source); return spec === null ? null : resolve(file, spec); } };
    estraverse.traverse(ast, { enter: node => VISIT[node.type]?.(node, context), fallback: 'iteration' });
    if (file.startsWith('src/') && !file.endsWith('.test.js')) exported.set(file, names);
  }
  return unusedOf(exported, used);
}

function unusedOf(exported, used) {
  const unused = [];
  for (const [file, names] of exported) {
    const u = used.get(file) ?? new Set();
    const entry = ENTRY_EXPORTS[file] ?? [];
    if (u.has('*') || entry.includes('*')) continue;
    for (const name of names) if (!u.has(name) && !entry.includes(name)) unused.push(`${file} ${name}`);
  }
  return unused.sort();
}

const bound = id => id.type === 'Identifier' ? [id.name]
  : id.type === 'ObjectPattern' ? id.properties.flatMap(p => bound(p.value ?? p.argument))
    : id.type === 'ArrayPattern' ? id.elements.filter(Boolean).flatMap(bound)
      : id.type === 'AssignmentPattern' ? bound(id.left) : id.type === 'RestElement' ? bound(id.argument) : [];

export function trackedFiles() {
  return execFileSync('git', ['ls-files', '--', ...SCANNED.flatMap(d => [`${d}/*.js`, `${d}/*.mjs`])], { encoding: 'utf8' }).trim().split('\n').filter(f => !f.startsWith('src/vendor/'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const unused = analyse(trackedFiles());
  for (const line of unused) console.log(line);
  console.error(`${unused.length} unused export(s) in src/`);
  process.exitCode = unused.length ? 1 : 0;
}

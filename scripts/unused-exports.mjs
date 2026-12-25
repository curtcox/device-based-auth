#!/usr/bin/env node
/**
 * Exports that no other file imports (^unused-exports), in the Worker, the pages, the scripts and the
 * test helpers (OWNED); and exports only tests import whose own module never uses them either
 * (^test-only-code), which is code that looks built and does nothing. Reads every tracked
 * JavaScript file that could import them, resolves each relative import to a file, and lists the
 * names left over. A namespace import (`import * as m`), `export *` or a literal dynamic `import()`
 * counts as using every export of its target. Packages are scanned but not held to this: what they
 * export is their published or released interface.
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
const ENTRY_EXPORTS = { 'src/index.js': ['*'], 'src/utils/time.js': ['*'] };

/** Exports only tests use, on purpose: what each is for. */
const FOR_TESTS = {
  'scripts/process-tree.mjs': ['childrenOf'], // test-utils/leftover-processes.js finds what a test file left running
  'src/api/dry-run.js': ['QUOTE_KINDS'], // the `quote` values a route may name
  'src/durable-objects/registry-do.js': ['SEEDED_ACTIONS_DIGEST'], // fails when the seeds change without a new version
  'src/services/apple-attestation.js': ['APPLE_ROOT_SPKI_SHA256'], // pins the root beside it
  'src/services/tpm-attestation.js': ['MICROSOFT_TPM_ROOT_SPKI_SHA256'], // pins the root beside it
  'src/utils/free-paths.js': ['FREE_PATHS', 'METER_CHARGE', 'freeCost'], // measured costs of what is free (PRINCIPLES.md §4.1.2)
  'src/utils/pricing.js': ['passesFloor'], // the price-floor rule
};
/** A cache kept in a module is emptied between tests by an export named for that. */
const TEST_RESET = /^(clear|forget|reset)[A-Z]/;

const OWNED = ['src/', 'scripts/', 'frontend/js/', 'frontend/tests/', 'test-utils/'];
const isTest = file => /\.(test|spec)\.m?js$/.test(file) || /^(test-utils|frontend\/tests)\//.test(file);
const SCANNED = ['src', 'scripts', 'test-utils', 'packages', 'docs/samples', 'docs/examples', 'spec', 'frontend/tests', 'frontend/js'];

function parse(file) {
  try { return espree.parse(readFileSync(file, 'utf8'), { ecmaVersion: 'latest', sourceType: 'module' }); } catch { return null; }
}

function resolve(from, spec) {
  // A page imports from its site's root, which is frontend/.
  const base = spec.startsWith('/') ? path.join('frontend', spec) : spec.startsWith('.') ? path.normalize(path.join(path.dirname(from), spec)) : null;
  if (!base) return null;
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

/** Is `node` a use of the name it spells, not a property or key that happens to share it? */
const isUse = (node, parent) => !(parent?.type === 'MemberExpression' && parent.property === node && !parent.computed)
  && !(parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)
  && !parent?.type.startsWith('Export');

/**
 * What `files` export, use of each other, and use themselves:
 * `exported` file -> Set(name), `importers` file -> Map(name | '*' -> Set(file)), `mentions` file -> Map(name -> count).
 */
function read(files) {
  const exported = new Map(), importers = new Map(), mentions = new Map();
  for (const file of files) {
    const ast = parse(file);
    if (!ast) continue;
    const names = new Set(), counts = new Map();
    const use = (target, name) => {
      if (!target) return;
      if (!importers.has(target)) importers.set(target, new Map());
      const by = importers.get(target);
      by.set(name, (by.get(name) ?? new Set()).add(file));
    };
    const context = { use, own: name => names.add(name), target: source => { const spec = literalSource(source); return spec === null ? null : resolve(file, spec); } };
    estraverse.traverse(ast, { fallback: 'iteration', enter(node, parent) {
      VISIT[node.type]?.(node, context);
      if (node.type === 'Identifier' && isUse(node, parent)) counts.set(node.name, (counts.get(node.name) ?? 0) + 1);
    } });
    mentions.set(file, counts);
    if (OWNED.some(dir => file.startsWith(dir)) && !/\.(test|spec)\.m?js$/.test(file)) exported.set(file, names);
  }
  return { exported, importers, mentions };
}

/** `{ unused, testOnly }`: the names nothing imports, and those only tests do that their module does not use. */
export function analyse(files) {
  const { exported, importers, mentions } = read(files);
  const unused = [], testOnly = [];
  for (const [file, names] of exported) {
    const entry = ENTRY_EXPORTS[file] ?? [];
    if (entry.includes('*')) continue;
    const by = importers.get(file) ?? new Map();
    for (const name of names) {
      if (entry.includes(name)) continue;
      const users = [...by.get(name) ?? [], ...by.get('*') ?? []];
      if (!users.length) unused.push(`${file} ${name}`);
      // Its declaration is one mention.
      else if (!isTest(file) && users.every(isTest) && !TEST_RESET.test(name) && !FOR_TESTS[file]?.includes(name) && (mentions.get(file).get(name) ?? 0) <= 1) testOnly.push(`${file} ${name}`);
    }
  }
  return { unused: unused.sort(), testOnly: testOnly.sort() };
}

const bound = id => id.type === 'Identifier' ? [id.name]
  : id.type === 'ObjectPattern' ? id.properties.flatMap(p => bound(p.value ?? p.argument))
    : id.type === 'ArrayPattern' ? id.elements.filter(Boolean).flatMap(bound)
      : id.type === 'AssignmentPattern' ? bound(id.left) : id.type === 'RestElement' ? bound(id.argument) : [];

export function trackedFiles() {
  return execFileSync('git', ['ls-files', '--', ':(glob)*.config.js', ...SCANNED.flatMap(d => [`${d}/*.js`, `${d}/*.mjs`])], { encoding: 'utf8' }).trim().split('\n').filter(f => !f.startsWith('src/vendor/'));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { unused, testOnly } = analyse(trackedFiles());
  for (const line of unused) console.log(`${line}: nothing imports it`);
  for (const line of testOnly) console.log(`${line}: only tests use it`);
  process.exitCode = unused.length || testOnly.length ? 1 : 0;
}

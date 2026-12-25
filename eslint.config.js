import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import dba from './scripts/eslint-plugin-dba.mjs';

// readFile(0) (fs/promises or fs) fails when stdin is a pipe: use text(process.stdin) from
// node:stream/consumers (docs/ops/build-guards.md, problem 5).
const STDIN_MESSAGE = 'readFile(0) fails on a piped stdin: use text(process.stdin) from node:stream/consumers.';
const STDIN_READS = [
  { selector: "CallExpression[callee.name='readFile'][arguments.0.value=0]", message: STDIN_MESSAGE },
  { selector: "CallExpression[callee.property.name='readFile'][arguments.0.value=0]", message: STDIN_MESSAGE },
];

// Per-route behaviour is a route attribute (done/architecture_hygiene.md A2, B2): code outside the
// route table must not branch on a handler name. Ratcheted in scripts/lint-baseline.json until
// A2 and A3 remove the existing cases; the message prefix is what scripts/lint-ratchet.mjs counts.
const BRANCH_MESSAGE = 'Name-keyed branching: give the route an attribute and read that, instead of comparing its handler name.';
const NAME_BRANCHES = [
  { selector: "BinaryExpression[operator=/^[!=]==?$/] > MemberExpression[property.name='handler']", message: BRANCH_MESSAGE },
  { selector: "SwitchStatement > MemberExpression.discriminant[property.name='handler']", message: BRANCH_MESSAGE },
  { selector: "CallExpression[callee.property.name=/^(includes|has)$/] > MemberExpression.arguments[property.name='handler']", message: BRANCH_MESSAGE },
  { selector: "CallExpression[callee.property.name=/^(includes|has)$/] > Identifier.arguments[name='handler']", message: BRANCH_MESSAGE },
];

// Module boundaries (done/architecture_hygiene.md B4). Patterns match the import text, so they are
// written for the relative paths each directory uses.
const ACCOUNT_INTERNALS = {
  group: ['**/durable-objects/account/*', './account/*', '!**/durable-objects/account/shared.js', '!./account/shared.js'],
  message: "AccountDO's operation groups are reached through rpc(env.ACCOUNTS, …), or account/shared.js; move a shared constant to src/utils/limits.js.",
};
const NO_API = {
  group: ['../api/*', '../../api/*'],
  message: 'Lower layers do not import route handlers in src/api/: move shared helpers into src/services, src/auth or src/utils.',
};
const restrict = (...patterns) => ['error', { patterns }];
// Per-function size and complexity (^complexity-ratchet; since ESLint 9, `?.` and default values count
// towards complexity). Functions over these when the rules
// arrived are held to scripts/lint-baseline.json by how far over they are, so they may only shrink.
const COMPLEXITY = {
  complexity: ['error', 20], 'max-statements': ['error', 40], 'max-lines-per-function': ['error', { max: 80, skipBlankLines: true, skipComments: true }],
  'max-depth': ['error', 4], 'max-params': ['error', 6],
};
// Tests, test fakes and samples are exempt, and so is vendored code (src/vendor is edited in its own repo).
const NOT_COMPLEXITY = ['**/*.test.js', '**/*.test.mjs', '**/*.spec.js', 'frontend/tests/**', 'test-utils/**', 'docs/samples/**', 'docs/examples/**', 'src/vendor/**'];

export default defineConfig([
  // node_modules/ is ignored by default; the rest is generated, built, or vendored and pinned by its hash.
  globalIgnores(['frontend/sdk/', 'frontend/lib/', 'frontend/vendor/', 'packages/cli/vendor/', '**/.wrangler/']),
  js.configs.recommended,
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module', globals: { ...globals.browser, ...globals.node } },
    plugins: { dba },
    rules: {
      'no-restricted-syntax': ['error', ...STDIN_READS],
      // Off: it refuses `let ok = false; try { ok = … } catch { ok = false; }`, which says outright
      // that a failed check fails closed.
      'no-useless-assignment': 'off',
      'no-constant-condition': ['error', { checkLoops: false }],
      'no-unused-vars': ['error', { varsIgnorePattern: '^_', argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' }],
    },
  },
  { files: ['**/*.js', '**/*.mjs'], ignores: NOT_COMPLEXITY, rules: COMPLEXITY },
  // Durations and money are named in the policy and time modules (^lint-constants, scripts/eslint-plugin-dba.mjs).
  { files: ['src/**/*.js'], ignores: ['**/*.test.js', 'src/vendor/**', 'src/utils/time.js'], rules: { 'dba/duration-literal': 'error' } },
  { files: ['src/**/*.js'], ignores: ['**/*.test.js', 'src/vendor/**', 'src/utils/pricing.js', 'src/utils/cost-policy.js', 'src/utils/limits.js'], rules: { 'dba/money-literal': 'error' } },
  { files: ['src/**/*.js'], ignores: ['**/*.test.js'], rules: { 'no-restricted-syntax': ['error', ...STDIN_READS, ...NAME_BRANCHES] } },
  { files: ['src/**/*.js'], ignores: ['src/durable-objects/account/**', 'src/durable-objects/account-do.js', '**/*.test.js'], rules: { 'no-restricted-imports': restrict(ACCOUNT_INTERNALS) } },
  { files: ['src/services/**/*.js', 'src/auth/**/*.js', 'src/providers/**/*.js'], ignores: ['**/*.test.js'], rules: { 'no-restricted-imports': restrict(ACCOUNT_INTERNALS, NO_API) } },
  { files: ['src/durable-objects/**/*.js'], ignores: ['src/durable-objects/account/**', 'src/durable-objects/account-do.js', '**/*.test.js'], rules: { 'no-restricted-imports': restrict(ACCOUNT_INTERNALS, NO_API) } },
  { files: ['src/durable-objects/account/**/*.js', 'src/durable-objects/account-do.js'], ignores: ['**/*.test.js'], rules: { 'no-restricted-imports': restrict(NO_API) } },
  { files: ['src/utils/**/*.js'], ignores: ['**/*.test.js'], rules: { 'no-restricted-imports': restrict(ACCOUNT_INTERNALS, { group: ['../api/*', '../services/*', '../durable-objects/*', '../providers/*', '../auth/*'], message: 'src/utils is the bottom layer: it imports nothing else from src/.' }) } },
  // test.js lets go of a test's route handlers when it ends; Playwright's own `test` fails now and then without that.
  { files: ['frontend/tests/**/*.js'], ignores: ['frontend/tests/test.js'], rules: { 'no-restricted-imports': ['error', { name: '@playwright/test', message: "Import test and expect from './test.js'." }] } },
  // Its released copies are immutable: attach the cause and drop this with the next kit release.
  { files: ['packages/docs-kit/src/publish.js'], rules: { 'preserve-caught-error': 'off' } },
  // From packages/<name>/a.js the Worker is ../../src/, one level deeper per directory.
  ...[1, 2, 3, 4].map(depth => ({
    files: [`packages/${'*/'.repeat(depth)}*.{js,mjs}`], ignores: ['**/*.test.js'],
    rules: { 'no-restricted-imports': restrict({ group: [`${'../'.repeat(depth + 1)}src/*`], message: 'Packages are published on their own: they never import the Worker in src/.' }) },
  })),
]);

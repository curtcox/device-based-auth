import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

// The repository's own lint rules that guard against bugs that shipped (docs/ops/build-guards.md).
const lint = async (code, filePath = 'packages/cli/commands/example.js') => (await new ESLint({ cwd: process.cwd() }).lintText(code, { filePath }))[0].messages.map(message => message.message);

test('refuses an asynchronous read of stdin by file descriptor', async () => {
  expect(await lint("import { readFile } from 'node:fs/promises';\nexport const read = () => readFile(0, 'utf8');\n")).toEqual([expect.stringMatching(/piped stdin/)]);
  expect(await lint("import fs from 'node:fs/promises';\nexport const read = () => fs.readFile(0, 'utf8');\n")).toEqual([expect.stringMatching(/piped stdin/)]);
});

test('allows reading stdin as a stream, and files by path', async () => {
  expect(await lint("import { text } from 'node:stream/consumers';\nimport { readFile } from 'node:fs/promises';\nexport const read = path => path === '-' ? text(process.stdin) : readFile(path, 'utf8');\n")).toEqual([]);
});

// Architecture hygiene (done/architecture_hygiene.md B2, B4).
test('refuses branching on a route handler name in src/', async () => {
  for (const code of ["export const f = route => route.handler === 'renew';\n", 'export const f = route => { switch (route.handler) { default: return 1; } };\n',
    "export const f = route => ['a'].includes(route.handler);\n", 'export const f = (handler, S) => S.has(handler);\n']) {
    expect(await lint(code, 'src/api/example.js'), code).toEqual([expect.stringMatching(/^Name-keyed branching/)]);
  }
  expect(await lint('export const f = (H, route) => Object.hasOwn(H, route.handler) && H[route.handler];\n', 'src/index-example.js')).toEqual([]);
});

test('refuses duration and money literals in src/ outside the time and policy modules', async () => {
  const flagged = async (code, file = 'src/api/example.js') => (await lint(code, file)).filter(m => /^(Duration literal|Time unit|Money literal)/.test(m));
  expect(await flagged('export const a = 5 * 60 * 1000, b = 86_400_000, c = 24 * 60 * 60;\n')).toHaveLength(3);
  expect(await flagged('const MINUTE = 1;\nexport { MINUTE };\n')).toHaveLength(1);
  expect(await flagged('export const fee = 500, o = { price_microdollars: 20 }, free = { cost_microdollars: 0 };\n')).toHaveLength(2);
  expect(await flagged('export const status = 404, size = 1000, n = 60;\n')).toEqual([]);
  expect(await flagged('export const DAY = 86_400_000;\n', 'src/utils/time.js')).toEqual([]);
  expect(await flagged('export const fee = 500;\n', 'src/utils/pricing.js')).toEqual([]);
  expect(await flagged('export const t = 60 * 1000;\n', 'src/api/example.test.js')).toEqual([]);
});

test('keeps module boundaries', async () => {
  const imports = async (from, file) => (await lint(`import { x } from '${from}';\nexport { x };\n`, file)).filter(m => /restricted/.test(m)).length;
  expect(await imports('../durable-objects/account/links.js', 'src/api/example.js')).toBe(1);
  expect(await imports('./account/links.js', 'src/durable-objects/example.js')).toBe(1);
  expect(await imports('../durable-objects/account/shared.js', 'src/api/example.js')).toBe(0);
  expect(await imports('./links.js', 'src/durable-objects/account/example.js')).toBe(0);
  expect(await imports('../api/keys.js', 'src/services/example.js')).toBe(1);
  expect(await imports('../api/mcp-oauth.js', 'src/auth/example.js')).toBe(1);
  expect(await imports('../../api/provenance.js', 'src/providers/platform/example.js')).toBe(1);
  expect(await imports('../../api/email-address.js', 'src/durable-objects/account/example.js')).toBe(1);
  expect(await imports('../api/keys.js', 'src/durable-objects/example.js')).toBe(1);
  expect(await imports('../services/email.js', 'src/utils/example.js')).toBe(1);
  expect(await imports('../../src/index.js', 'packages/cli/example.js')).toBe(1);
  expect(await imports('../../../src/index.js', 'packages/verify/src/example.js')).toBe(1);
  expect(await imports('../src/ids.js', 'packages/docs-kit/node/example.mjs')).toBe(0);
});

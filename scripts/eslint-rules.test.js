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

// Architecture hygiene (todo/architecture_hygiene.md B2, B4).
test('refuses branching on a route handler name in src/', async () => {
  for (const code of ["export const f = route => route.handler === 'renew';\n", 'export const f = route => { switch (route.handler) { default: return 1; } };\n',
    "export const f = route => ['a'].includes(route.handler);\n", 'export const f = (handler, S) => S.has(handler);\n']) {
    expect(await lint(code, 'src/api/example.js'), code).toEqual([expect.stringMatching(/^Name-keyed branching/)]);
  }
  expect(await lint('export const f = (H, route) => Object.hasOwn(H, route.handler) && H[route.handler];\n', 'src/index-example.js')).toEqual([]);
});

test('keeps module boundaries', async () => {
  const imports = async (from, file) => (await lint(`import { x } from '${from}';\nexport { x };\n`, file)).filter(m => /restricted/.test(m)).length;
  expect(await imports('../durable-objects/account/links.js', 'src/api/example.js')).toBe(1);
  expect(await imports('./account/links.js', 'src/durable-objects/example.js')).toBe(1);
  expect(await imports('../durable-objects/account/shared.js', 'src/api/example.js')).toBe(0);
  expect(await imports('./links.js', 'src/durable-objects/account/example.js')).toBe(0);
  expect(await imports('../api/keys.js', 'src/services/example.js')).toBe(1);
  expect(await imports('../services/email.js', 'src/utils/example.js')).toBe(1);
  expect(await imports('../../src/index.js', 'packages/cli/example.js')).toBe(1);
  expect(await imports('../../../src/index.js', 'packages/verify/src/example.js')).toBe(1);
  expect(await imports('../src/ids.js', 'packages/docs-kit/node/example.mjs')).toBe(0);
});

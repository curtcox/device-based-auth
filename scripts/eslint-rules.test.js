import { ESLint } from 'eslint';
import { expect, test } from 'vitest';

// The repository's own lint rules that guard against bugs that shipped (docs/ops/build-guards.md).
const lint = async code => (await new ESLint({ cwd: process.cwd() }).lintText(code, { filePath: 'packages/cli/commands/example.js' }))[0].messages.map(message => message.message);

test('refuses an asynchronous read of stdin by file descriptor', async () => {
  expect(await lint("import { readFile } from 'node:fs/promises';\nexport const read = () => readFile(0, 'utf8');\n")).toEqual([expect.stringMatching(/piped stdin/)]);
  expect(await lint("import fs from 'node:fs/promises';\nexport const read = () => fs.readFile(0, 'utf8');\n")).toEqual([expect.stringMatching(/piped stdin/)]);
});

test('allows reading stdin as a stream, and files by path', async () => {
  expect(await lint("import { text } from 'node:stream/consumers';\nimport { readFile } from 'node:fs/promises';\nexport const read = path => path === '-' ? text(process.stdin) : readFile(path, 'utf8');\n")).toEqual([]);
});

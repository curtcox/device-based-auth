import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

// Every option that reads `-` from stdin, run as a real process with a pipe on stdin: an
// asynchronous read of file descriptor 0 passed unit tests and failed here (docs/ops/build-guards.md,
// problem 5). Each is given input it must read and then refuse, which needs no device or server.
const CASES = [
  [['inspect', '-'], /That is not a credential/],
  [['import', '-'], /That is not a credential/],
  [['statement', '--aud', 'x.example', '--payload', '-'], /--payload must hold a JSON object/],
  [['message', 'sign', '--act', 'a:b', '--to', 'x.example', '--body', '-'], /--body must hold a JSON value/],
  [['message', 'send', 'http://127.0.0.1:9/x', '-'], /Expected the JSON object dba message sign prints/],
  [['message', 'verify', '-', '--audience', 'x.example'], /Expected the JSON object dba message sign prints/],
  [['enhance-check', '-'], /1 file checked/]
];

test.each(CASES)('dba %j reads a piped stdin', (args, expected) => {
  const result = spawnSync(process.execPath, ['packages/cli/dba.js', ...args], {
    input: 'nope', encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, DBA_HOME: '/nonexistent/dba-test', DBA_KEY_STORE: 'file', DBA_ORIGIN: 'http://127.0.0.1:9' }
  });
  expect(result.stdout + result.stderr).toMatch(expected);
  expect(result.stderr).not.toMatch(/EAGAIN|ESPIPE|EISDIR|EBADF/);
});

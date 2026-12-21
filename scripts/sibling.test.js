import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeAll, expect, test, vi } from 'vitest';
import { clone, planPush, push, pin, readPins, writePin, report, siblingOf } from './sibling.mjs';

const git = (dir, ...args) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const commit = (dir, file, text) => { writeFileSync(join(dir, file), text); git(dir, 'add', file); git(dir, 'commit', '--quiet', '-m', `change ${file}`); return git(dir, 'rev-parse', 'HEAD'); };
let base; let ci;
// Every test runs dozens of git processes, which take seconds each on a busy machine.
vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

beforeAll(() => {
  Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
  base = mkdtempSync(join(tmpdir(), 'dba-sibling-test-'));
  process.env.DBA_SIBLING_REMOTE_BASE = `${base}/`;
  const shas = {};
  for (const name of ['hashbin.org', 'cronly', 'subetha']) {
    execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', join(base, `${name}.git`)]);
    const seed = join(base, `seed-${name}`);
    execFileSync('git', ['clone', '--quiet', join(base, `${name}.git`), seed], { stdio: 'ignore' });
    git(seed, 'checkout', '--quiet', '-b', 'main');
    shas[name] = commit(seed, 'README', name);
    git(seed, 'push', '--quiet', 'origin', 'main');
  }
  ci = join(base, 'ci.yml');
  writeFileSync(ci, `jobs:\n  joined-stack:\n    with:\n      hashbin_ref: ${shas['hashbin.org']}\n      cronly_ref: ${shas.cronly}\n      subetha_ref: ${shas.subetha}\n`);
});

test('pushes exactly the commits made in a clean clone, and refuses a different count', () => {
  const dir = clone('cronly', join(base, 'work-1'));
  commit(dir, 'a.txt', 'a');
  expect(() => planPush(dir, 2)).toThrow(/Expected 2 new commit\(s\) on cronly, found 1/);
  expect(push(dir, 1).commits).toHaveLength(1);
});

test('refuses a clone of a local checkout, which can carry its unpushed commits', () => {
  const local = clone('cronly', join(base, 'local-checkout'));
  commit(local, 'unpushed.txt', 'not mine');
  const copy = join(base, 'copy-of-local');
  execFileSync('git', ['clone', '--quiet', local, copy], { stdio: 'ignore' });
  expect(() => siblingOf(copy)).toThrow(/not a sibling's own repository/);
});

test('refuses when main has moved on, and says how to catch up', () => {
  const mine = clone('subetha', join(base, 'work-2'));
  const theirs = clone('subetha', join(base, 'work-3'));
  commit(theirs, 'b.txt', 'b'); push(theirs, 1);
  commit(mine, 'c.txt', 'c');
  expect(() => planPush(mine, 1)).toThrow(/main has moved on.*pull --rebase/);
});

test('pins only a commit on main, and reports how far each pin lags', () => {
  const dir = clone('hashbin.org', join(base, 'work-4'));
  const unpushed = commit(dir, 'd.txt', 'd');
  expect(() => pin('hashbin.org', unpushed, ci)).toThrow(/not on hashbin.org's main/);
  push(dir, 1);
  expect(pin('hashbin.org', dir, ci)).toBe(unpushed);
  expect(readPins(readFileSync(ci, 'utf8'))['hashbin.org']).toBe(unpushed);
  const { lines, problems } = report(ci, { strict: true });
  expect(lines.find(line => line.startsWith('hashbin.org'))).toMatch(/current$/);
  expect(lines.find(line => line.startsWith('cronly'))).toMatch(/1 commit\(s\) behind main/);
  expect(problems).toEqual(['cronly', 'subetha']);
  expect(report(ci).problems).toEqual([]);
});

test('rewrites one pin and refuses short ids', () => {
  const text = readFileSync(ci, 'utf8');
  expect(readPins(writePin(text, 'cronly', 'f'.repeat(40))).cronly).toBe('f'.repeat(40));
  expect(() => writePin(text, 'cronly', 'abc1234')).toThrow(/full commit id/);
});

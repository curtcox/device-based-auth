import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// `dba keys create … -- COMMAND` (^key-to-command) against the real API and real child processes.
const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async () => held.device, accountAuth: async () => ({ device: held.device }) }));
const { keysCommand } = await import('./commands/keys.js');
const { enrollmentTokensCommand } = await import('./commands/enrollment-tokens.js');
const { findCommand } = await import('./commands/secret-command.js');
const { ApiError } = await import('./errors.js');
const { testEnv, call, enroll, newDevice, setFunds } = await import('../../test-utils/env.js');

let env; let printed; let profile; let kept; let dir; let seen; let refuse;
beforeEach(async () => {
  printed = []; kept = new Map(); refuse = () => null;
  dir = mkdtempSync(join(tmpdir(), 'dba-give-')); seen = join(mkdtempSync(join(tmpdir(), 'dba-seen-')), 'seen.json');
  for (const stream of [process.stdout, process.stderr]) vi.spyOn(stream, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { aud: ['devicebasedauth.org', 'hashbin.org'], grants: [{ actions: ['dba:keys:read', 'dba:keys:write', 'dba:account:read', 'dba:credentials:issue'] }, { actions: ['hashbin:content:write'] }], name: 'Laptop' })).approve.body;
  held.device = {};
  const secrets = { name: 'a test store', backend: 'test', save: async (k, v) => { kept.set(k, v); return true; }, load: async k => kept.get(k) ?? null, remove: async k => { kept.delete(k); } };
  profile = { paths: { dir }, secrets, client: { request: async (method, path, { body } = {}) => {
    const refusal = refuse(method, path); if (refusal) throw refusal;
    const answer = await call(env, method, path, { headers: await device.headers(method, path, credential), body });
    if (answer.status >= 400) throw new ApiError(answer.body.error, answer.body.code, answer.status, answer.body);
    return answer.body;
  } } };
});
afterEach(() => vi.restoreAllMocks());

/** A command that records what it was given, then does `then` (JavaScript). */
const command = (then = '') => [process.execPath, '-e', `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{require('fs').writeFileSync(${JSON.stringify(seen)},JSON.stringify({stdin:s,argv:process.argv,env:process.env}));${then}})`, 'an argument'];
const given = () => JSON.parse(readFileSync(seen, 'utf8'));
const run = (positionals, options = {}, program) => keysCommand(profile, { positionals, options, program });
const create = (program, options) => run(['create'], { name: 'CI', scopes: 'account:read', wait: '30', ...options }, program);
const changes = async () => (await call(env, 'GET', '/api/v1/change-requests', { auth: 'alice' })).body.items;
async function decide(verb) {
  await vi.waitFor(async () => expect((await changes())[0]?.status).toBe('pending'));
  const [{ id, digest }] = await changes();
  await call(env, 'POST', `/api/v1/change-requests/${id}/${verb}`, { auth: 'alice', body: { digest } });
  return id;
}
const works = async secret => (await call(env, 'GET', '/api/v1/account', { headers: { Authorization: `ApiKey ${secret}` } })).status;
const theKey = async () => (await call(env, 'GET', '/api/v1/keys', { auth: 'alice' })).body.items[0];
/** Nothing dba wrote or kept holds the secret. */
function expectNoCopy() {
  expect(printed.join('')).not.toContain('dbak_');
  expect(kept.size).toBe(0);
  expect(readdirSync(dir)).toEqual([]);
}

it('gives the secret to the command on its standard input and nowhere else', async () => {
  profile.secrets.save = async () => { throw new Error('the store must not be asked'); };
  const creating = create(command()); await decide('approve');
  expect(await creating).toBe(0);
  const { stdin, argv, env: environment } = given();
  expect(stdin).toMatch(/^dbak_[A-Za-z0-9_.-]+$/);
  expect(await works(stdin)).toBe(200);
  expect(argv.at(-1)).toBe('an argument');
  expect(JSON.stringify([argv, environment])).not.toContain('dbak_');
  expect(printed.join('')).toContain('dba kept no copy');
  expectNoCopy();
}, 15000);

it('works without an OS secret store, and says how it went as JSON', async () => {
  profile.secrets = null;
  const creating = create(command(), { json: true }); await decide('approve');
  expect(await creating).toBe(0);
  const answer = JSON.parse(printed.find(text => text.startsWith('{')));
  expect(answer).toEqual({ id: (await theKey()).id, given_to: process.execPath, length: given().stdin.length });
}, 15000);

it('looks for the command before asking anyone', async () => {
  for (const missing of ['dba-no-such-program', './nor/this', dir]) await expect(create([missing])).rejects.toThrow('There is no program');
  const plain = join(dir, 'not-executable'); writeFileSync(plain, 'x', { mode: 0o600 });
  await expect(create([plain])).rejects.toThrow('nothing was asked for');
  await expect(create(command(), { out: join(dir, 'x') })).rejects.toThrow('not both');
  await expect(run(['revoke', 'key_x'], {}, command())).rejects.toThrow('takes no command');
  expect(await changes()).toEqual([]);
});

it('finds a command on the PATH, as a shell would', async () => {
  const tool = join(dir, 'tool'); writeFileSync(tool, '#!/bin/sh\n'); chmodSync(tool, 0o755);
  expect(await findCommand(['tool', '-x'], { env: { PATH: `/nowhere:${dir}` }, platform: 'linux' })).toEqual({ name: 'tool', path: tool, args: ['-x'] });
  writeFileSync(join(dir, 'gh.exe'), ''); chmodSync(join(dir, 'gh.exe'), 0o755);
  expect((await findCommand(['gh'], { env: { PATH: dir }, platform: 'win32' })).path).toBe(join(dir, 'gh.exe'));
  await expect(findCommand(['tool'], { env: { PATH: dir }, platform: 'win32' })).rejects.toThrow('cmd /c');
});

it('revokes the key when the command fails, is killed or cannot start', async () => {
  const broken = join(mkdtempSync(join(tmpdir(), 'dba-bin-')), 'broken'); writeFileSync(broken, '#!/no/such/interpreter\n'); chmodSync(broken, 0o755);
  for (const [program, why] of [[command('process.exit(7)'), 'failed with exit status 7'], [command("process.kill(process.pid,'SIGKILL')"), 'was stopped by SIGKILL'], [[broken], 'could not be started']]) {
    printed.length = 0;
    const creating = create(program); await decide('approve');
    expect(await creating).toBe(1);
    expect(printed.join('')).toContain(why);
    expect(printed.join('')).toMatch(/so key_\w+ was revoked/);
    expect((await call(env, 'GET', '/api/v1/keys', { auth: 'alice' })).body.items.every(k => k.revoked_at)).toBe(true);
    expectNoCopy();
  }
  expect(await works(given().stdin)).toBe(401);
}, 30000);

it('says exactly what to do when the key could not be revoked', async () => {
  refuse = method => method === 'DELETE' ? new ApiError('Could not reach the server', 'network_error') : null;
  const creating = create(command('process.exit(1)'), { json: true }); await decide('approve');
  expect(await creating).toBe(1);
  const { id } = await theKey();
  expect(printed.join('')).toContain(`could NOT be revoked (Could not reach the server)`);
  expect(printed.join('')).toContain(`run dba keys revoke ${id}`);
  expect(JSON.parse(printed.find(text => text.startsWith('{')))).toMatchObject({ id, revoked: false });
}, 15000);

it('does not stop part way: interrupted, it stops the command and revokes the key', async () => {
  const before = process.listenerCount('SIGTERM');
  const creating = create(command('setInterval(()=>{},1000)')); await decide('approve');
  await vi.waitFor(() => expect(existsSync(seen)).toBe(true), { timeout: 10000 });
  process.emit('SIGTERM', 'SIGTERM');
  expect(await creating).toBe(1);
  expect(printed.join('')).toContain('was stopped by SIGTERM');
  expect((await theKey()).revoked_at).toBeTruthy();
  expect(process.listenerCount('SIGTERM')).toBe(before);
}, 20000);

it('runs nothing when the owner refuses, and collects later with the same command', async () => {
  const refused = create(command()); await decide('deny');
  expect(await refused).toBe(1);
  expect(existsSync(seen)).toBe(false);
  expectNoCopy();

  expect(await create(command(), { wait: '1' })).toBe(3);
  expect(printed.join('')).toMatch(/dba keys collect chg_\w+ -- /);
  const id = await decide('approve');
  await expect(run(['collect', id], {}, ['dba-no-such-program'])).rejects.toThrow('There is no program');
  profile.secrets = null;
  await expect(run(['collect', id])).rejects.toThrow('no OS secret store');
  // Neither used up the one collection.
  expect(await run(['collect', id], {}, command())).toBe(0);
  expect(await works(given().stdin)).toBe(200);
  expect(readdirSync(dir)).toEqual([]);
}, 20000);

it('says what a lost answer means, since the secret is given once', async () => {
  refuse = (method, path) => path.endsWith('/collect') ? new ApiError('Could not reach the server', 'network_error') : null;
  const creating = expect(create(command())).rejects.toThrow('Could not reach'); await decide('approve');
  await creating;
  expect(printed.join('')).toContain(`run dba keys revoke ${(await theKey()).id}`);
  expect(existsSync(seen)).toBe(false);
}, 15000);

it('forgets this computer\'s copies, and the key goes on working', async () => {
  const creating = create(); await decide('approve'); await creating;
  const [[id, secret]] = [...kept];
  writeFileSync(join(dir, `${id}.secret`), secret);
  expect(await run(['forget', id])).toBe(0);
  expect(kept.size).toBe(0);
  expect(readdirSync(dir)).toEqual([]);
  expect(await works(secret)).toBe(200);
  await expect(run(['forget', id])).rejects.toThrow('keeps no copy');
  await expect(run(['forget', 'nope'])).rejects.toThrow('Usage');
}, 15000);

it('gives an enrollment token to a command too, and revokes it when that fails', async () => {
  const token = program => enrollmentTokensCommand(profile, { positionals: ['create'], options: { aud: ['hashbin.org'], action: ['hashbin:content:write'], wait: '30' }, program });
  const first = token(command()); await decide('approve');
  expect(await first).toBe(0);
  expect(given().stdin).toMatch(/^dbae_/);
  const second = token(command('process.exit(2)')); await decide('approve');
  expect(await second).toBe(1);
  const { items } = (await call(env, 'GET', '/api/v1/enrollment-tokens', { auth: 'alice' })).body;
  expect(items.map(t => t.state).sort()).toEqual(['active', 'revoked']);
  expect(printed.join('')).not.toContain('dbae_');
}, 20000);

it('limits a key to the sites named, never dropping an empty name', async () => {
  await expect(create(command(), { scopes: 'authorize', aud: ['hashbin.org'] })).rejects.toThrow('You do not own hashbin.org');
  await expect(create(command(), { scopes: 'authorize', aud: [''] })).rejects.toThrow();
  expect((await call(env, 'GET', '/api/v1/keys', { auth: 'alice' })).body.items).toEqual([]);
  profile.client.request = async () => ({ items: [{ id: 'key_a', created_at: 0, name: 'Server', scopes: ['authorize'], audiences: ['example.com'] }, { id: 'key_b', kind: 'oauth', created_at: 0, name: 'App', scopes: ['audiences:write'], audiences: ['example.com'] }] });
  await run(['list']);
  expect(printed.join('').match(/only example\.com/g)).toHaveLength(1);
});

it('takes the command after -- on the real command line', async () => {
  const dba = args => new Promise(done => { execFile(process.execPath, [new URL('./dba.js', import.meta.url).pathname, ...args], { env: { ...process.env, DBA_HOME: dir } }, (error, stdout, stderr) => done(stderr)); });
  expect(await dba(['keys', 'create', '--name', 'CI', '--scopes', 'authorize', '--', 'dba-no-such-program', '--json', '--unknown'])).toContain('There is no program "dba-no-such-program"');
  expect(await dba(['keys', 'create', '--name', 'CI', '--scopes', 'authorize', '--'])).toContain('Give the command to run after --');
});

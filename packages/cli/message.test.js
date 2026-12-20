import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const held = vi.hoisted(() => ({ device: null }));
vi.mock('./commands/profile.js', async original => ({ ...await original(), usableDevice: async () => held.device }));
const { messageCommand } = await import('./commands/message.js');
const { decodeJws } = await import('@devicebasedauth/verify');
const { runAlarms, testEnv, call, enroll, newDevice, setFunds, worker, ORIGIN } = await import('../../test-utils/env.js');

const ROLE = 'role:role_PortalMonitors1';
let printed; let env; let cid;
const profile = { origin: ORIGIN };
beforeEach(async () => {
  printed = [];
  vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
  env = await testEnv(); await setFunds(env, 'alice', 1_000_000);
  const device = await newDevice();
  const { credential } = (await enroll(env, 'alice', device, { grants: [{ actions: ['hashbin:content:write'] }] })).approve.body;
  cid = decodeJws(credential).payload.cid; held.device = { key: device, credential };
});
afterEach(() => vi.restoreAllMocks());
const run = (positionals, options = {}, stdin = '') => messageCommand(profile, { positionals, options }, { readStdin: async () => stdin, fetch: (url, init) => worker.fetch(new Request(url, init), env, { waitUntil() {} }) });
const sign = async (extra, body) => { printed = []; await run(['sign'], { act: 'hashbin:content:write', to: ROLE, ...extra }, body); return printed.join(''); };
const verify = async (text, extra) => { printed = []; const status = await run(['verify'], { audience: 'hashbin.org', as: ROLE, ...extra }, text); return { status, text: printed.join('') }; };

it('signs a message that the receiver it names can check', async () => {
  const signed = await sign({ res: 'doc-1', body: '-' }, '{"n":1}');
  expect(await verify(signed, { json: true })).toMatchObject({ status: 0 });
  expect(JSON.parse(printed.join(''))).toMatchObject({ allow: true, action: 'hashbin:content:write', resource: 'doc-1', account: 'alice', claims: { to: ROLE, body: { n: 1 } } });
  expect((await verify(signed)).text).toMatch(/^Allowed: ok\nFrom dk_\S+ \(account alice\), to role:role_PortalMonitors1: hashbin:content:write on doc-1\nNot checked here/);
  expect(await verify(signed, { as: undefined })).toMatchObject({ status: 1, text: expect.stringContaining('wrong_addressee') });
  expect(await verify(await sign({ act: 'hashbin:content:delete' }))).toMatchObject({ status: 1, text: expect.stringContaining('forbidden') });
  expect((await call(env, 'DELETE', `/api/v1/credentials/${cid}`, { auth: 'alice' })).status).toBe(200);
  await runAlarms(env); // publishes the status list
  expect(await verify(signed)).toMatchObject({ status: 1, text: expect.stringContaining('revoked') });
});

it('says what is missing', async () => {
  for (const [positionals, options, stdin] of [[[], {}], [['sign'], { act: 'a:b' }], [['sign'], { act: 'a:*', to: ROLE }], [['sign'], { act: 'a:b', to: 'device:x' }], [['sign'], { act: 'a:b', to: ROLE, body: '-' }, 'nope'],
    [['verify'], {}], [['verify'], { audience: 'hashbin.org' }, 'nope'], [['verify'], { audience: 'hashbin.org', as: 'laptop' }, '{"message":"a","credential":"b"}']]) {
    await expect(run(positionals, options, stdin)).rejects.toThrow(/Usage|act must|to must|--body|Expected|--as/);
  }
});

it('reads standard input of a real process', async () => {
  const { spawnSync } = await import('node:child_process');
  // It gets past reading the body, and stops only at the missing credential.
  const run = input => spawnSync(process.execPath, ['packages/cli/dba.js', 'message', 'sign', '--act', 'a:b', '--to', 'x.example', '--body', '-'], { input, encoding: 'utf8', env: { ...process.env, DBA_HOME: '/nonexistent/dba-test', DBA_KEY_STORE: 'file' } }).stderr;
  expect(run('{"page":2}')).not.toMatch(/JSON value/);
  expect(run('{')).toMatch(/JSON value/);
});

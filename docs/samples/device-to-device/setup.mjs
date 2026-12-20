// What both examples need: account owners, and devices that are the dba CLI with a profile each.
// An owner here is a local development login; in real use it is a person on devicebasedauth.org.
import { spawn } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
if (new URL(origin).hostname !== 'localhost') throw new Error('These examples register local sites, so they need a local server (npm run dev:local)');
// The sample's keys stay away from your real ~/.config/dba. Leave this out in real use.
const env = { ...process.env, DBA_ORIGIN: origin, DBA_HOME: await mkdtemp(join(tmpdir(), 'dba-device-to-device-')), DBA_KEY_STORE: 'file' };
const CLI = fileURLToPath(new URL('../../../packages/cli/dba.js', import.meta.url)); // or: npm install -g @devicebasedauth/cli

/** Call devicebasedauth.org as the account `name`. Throws its error, with its code. */
export const owner = name => async (method, path, body) => {
  const response = await fetch(`${origin}/api/v1${path}`, { method, headers: { Authorization: `LocalDev ${name}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const answer = await response.json();
  if (!response.ok) throw Object.assign(new Error(`${answer.error} (${answer.code})`), { code: answer.code });
  return answer;
};

/** Register a site, or keep the one an earlier run registered. */
export const register = (as, site) => as('POST', '/audiences', site).catch(error => { if (error.code !== 'audience_exists') throw error; });

const running = new Set();
process.on('exit', () => { for (const child of running) child.kill(); });

/** Run `dba --profile NAME …` on that device: { code, out }. `saw(text)` hears everything it prints so far. */
export function dba(profile, args, { input = '', saw } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, '--profile', profile, ...args], { env }); running.add(child);
    let out = ''; let all = '';
    const heard = data => { all += data; Promise.resolve(saw?.(all)).catch(error => { child.kill(); reject(error); }); };
    child.stdout.on('data', data => { out += data; heard(data); });
    child.stderr.on('data', heard);
    child.on('error', reject);
    child.on('close', code => { running.delete(child); resolve({ code, out: out.trim(), all }); });
    child.stdin.end(input);
  });
}

/** Enroll a device. `as` approves it, as its owner would on the page the link opens. Returns its credential's contents. */
export async function enroll(profile, as, args) {
  let approved = false;
  const { code, all } = await dba(profile, ['enroll', ...args], { saw: async text => {
    const request = /#(enr_[\w-]+\.[\w-]+)\s/.exec(text)?.[1];
    if (request && !approved) { approved = true; await as('POST', '/enrollments/approve', { request }); }
  } });
  if (code !== 0) throw new Error(all);
  return JSON.parse((await dba(profile, ['status', '--json'])).out).credential;
}

/** Start a command that serves, and answer its address once it says it is listening. */
export function listen(profile, args) {
  let ready; const url = new Promise(resolve => { ready = resolve; });
  const done = dba(profile, ['peer', 'listen', '--once', ...args], { saw: text => { const at = /listening at (http\S+)/.exec(text)?.[1]; if (at) ready(at); } });
  return { done, url: Promise.race([url, done.then(({ all }) => { throw new Error(all); })]) };
}

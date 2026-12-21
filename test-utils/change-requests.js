import { afterEach, beforeEach, vi } from 'vitest';
import { testEnv, call, worker, setFunds, enroll, newDevice, ORIGIN } from './env.js';
import { createClient } from '../packages/cli/client.js';

/** What tests of changes made by the owner's approval share (src/api/change-requests.js). */

/** A device of alice's with these grants, and ways to call the API and an MCP tool as it. */
export async function deviceOf(env, grants, { aud = ['devicebasedauth.org'] } = {}) {
  const device = await newDevice();
  const credential = (await enroll(env, 'alice', device, { aud, grants, name: 'CI job' })).approve.body.credential;
  const as = async (method, path, body) => call(env, method, path, { headers: await device.headers(method, path.split('?')[0], credential), body });
  const tool = async (name, args) => {
    const { body } = await as('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
    return JSON.parse(body.result.content[0].text);
  };
  return { as, tool, device, credential };
}

/** The owner's side: read what waits, and approve it as it was shown. */
export const ownerOf = env => {
  const owner = (method, path, body) => call(env, method, path, { auth: 'alice', body });
  return {
    owner,
    waiting: async () => (await owner('GET', '/api/v1/change-requests')).body.items,
    approve: ({ id, digest }) => owner('POST', `/api/v1/change-requests/${id}/approve`, { digest })
  };
};

/**
 * Run `dba` commands as a device with these actions, each test on a fresh account. Only how the CLI
 * finds its credential is stubbed (an API key in the environment): the device signs every request.
 */
export function cliDevice(actions) {
  const cli = {};
  beforeEach(async () => {
    const printed = [];
    vi.spyOn(process.stdout, 'write').mockImplementation(text => { printed.push(String(text)); return true; });
    vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    vi.stubEnv('DBA_API_KEY', 'signed-by-the-device-instead');
    const env = await testEnv(); await setFunds(env, 'alice', 2_000_000);
    const { device, credential } = await deviceOf(env, [{ actions }]);
    const client = createClient({ origin: ORIGIN, fetch: async (url, init) => worker.fetch(new Request(url, { ...init, headers: { ...init.headers, ...await device.headers(init.method, new URL(url).pathname, credential) } }), env) });
    Object.assign(cli, ownerOf(env), { env, profile: { client }, printed: () => printed.join('') });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });
  return cli;
}

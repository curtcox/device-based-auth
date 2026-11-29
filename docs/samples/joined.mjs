// Run against dev:local: its sibling summaries are explicitly fictional, never production reads.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const account = `joined-sample-${crypto.randomUUID()}`;
async function api(method, path, body, secret) {
  const response = await fetch(`${origin}${path}`, { method, headers: { Authorization: secret ? `ApiKey ${secret}` : `LocalDev ${account}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
assert.equal((await (await fetch(`${origin}/api/public/config`)).json()).local, true, 'This sample uses local fictional balances only');
await api('POST', '/api/v1/dev/deposit', { amount_microdollars: 1000000 });
await api('POST', '/api/v1/joined', { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] });
const { secret } = await api('POST', '/api/v1/keys', { name: 'joined read sample', scopes: ['joined:read'] });
const joined = await api('GET', '/api/v1/joined', null, secret);
assert.equal(joined.local_stub, true); assert.equal(joined.sites.filter(s => s.joined).length, 4);
assert.equal((await api('GET', '/api/v1/joined', null, secret)).cached, true);
const cli = JSON.parse(execFileSync(process.execPath, ['packages/cli/dba.js', 'balances', '--json', '--fresh'], { env: { ...process.env, DBA_ORIGIN: origin, DBA_API_KEY: secret }, encoding: 'utf8' }));
assert.equal(cli.sites.filter(s => s.joined).length, 4);
await api('DELETE', '/api/v1/joined');
assert.equal((await api('GET', '/api/v1/joined', null, secret)).state, 'off');
console.log('ok joined balances, scoped read and revocation');

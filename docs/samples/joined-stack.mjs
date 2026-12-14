// Run by dev-joined.mjs --check, or against its mode-0600 DBA_JOINED_CONTEXT file.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/** Exercise real sibling linking, paid summaries, bounded caching, scoping and revocation. */
export async function verifyJoinedStack(context) {
  for (const name of ['dba', 'hashbin', 'cronly', 'subetha']) {
    const url = new URL(context[name]);
    assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost');
  }
  const api = async (site, method, path, body, auth = `LocalDev ${context.owner}`, expected = 200) => {
    const r = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const result = await r.json();
    assert.equal(r.status, expected, `${site} ${path}: ${r.status} (${result.code || result.error || 'unexpected response'}: ${String(result.error || '').slice(0, 200)})`);
    return result;
  };
  assert.equal((await api('dba', 'GET', '/api/public/config')).local, true);
  const sites = ['hashbin.org', 'cronly.org', 'subetha.us'];
  for (const [site, name] of [['hashbin', sites[0]], ['cronly', sites[1]], ['subetha', sites[2]]]) {
    const response = await fetch(`${context[site]}/.well-known/dba-site.json`);
    assert.equal(response.status, 200, `${site} discovery`);
    const metadata = await response.json();
    assert.equal(metadata.name, name); assert(metadata.service_tokens.includes('joined-view'));
  }
  const before = await api('hashbin', 'GET', '/api/balance');
  await api('dba', 'POST', '/api/v1/joined', { sites });
  const key = await api('dba', 'POST', '/api/v1/keys', { name: 'real local joined sample', scopes: ['joined:read'] });
  const auth = `ApiKey ${key.secret}`;
  try {
    const first = await api('dba', 'GET', '/api/v1/joined', undefined, auth);
    assert.equal(first.local_stub, false);
    assert.deepEqual(first.errors, []);
    assert.equal(first.sites.filter(site => site.joined).length, 4);
    assert.equal(first.sites.find(site => site.site === 'subetha.us').account, context.subetha_account);
    for (const [name, local] of [['hashbin.org', context.hashbin], ['cronly.org', context.cronly], ['subetha.us', context.subetha]]) {
      const site = first.sites.find(site => site.site === name);
      assert.equal(new URL(site.links.dashboard).origin, local);
      assert.equal(new URL(site.links.deposit).origin, local);
    }
    const cached = await api('dba', 'GET', '/api/v1/joined', undefined, auth);
    assert.equal(cached.cached, true);
    // Hashbin charges its generated dba_summary price in µ$ (GET /v1/prices); older pins charged 1¢.
    const prices = await fetch(`${context.hashbin}/v1/prices`).then(r => r.ok ? r.json() : null, () => null);
    const summaryPrice = prices?.skus?.dba_summary?.price_microdollars;
    const spent = after => summaryPrice === undefined ? (before.balance_cents - after.balance_cents) * 10_000 : before.balance_microdollars - after.balance_microdollars;
    const price = summaryPrice ?? 10_000;
    const afterCached = await api('hashbin', 'GET', '/api/balance');
    assert.equal(spent(afterCached), price, 'A cache hit must not charge another Hashbin refresh');
    const fresh = await api('dba', 'GET', '/api/v1/joined?fresh=1', undefined, auth);
    assert.equal(fresh.cached, false); assert.deepEqual(fresh.errors, []);
    const afterFresh = await api('hashbin', 'GET', '/api/balance');
    assert.equal(spent(afterFresh), 2 * price, 'A fresh real Hashbin summary costs exactly its published price');
    await api('dba', 'GET', '/api/v1/credentials', undefined, auth, 403);
    await api('dba', 'DELETE', '/api/v1/joined');
    assert.equal((await api('dba', 'GET', '/api/v1/joined', undefined, auth)).state, 'off');
    console.log('ok real four-site linking, paid joined summaries, cache, scope and revocation');
  } finally {
    await api('dba', 'DELETE', `/api/v1/keys/${key.id}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.env.DBA_JOINED_CONTEXT, 'Start scripts/dev-joined.mjs first; it prints the local context path');
  await verifyJoinedStack(JSON.parse(await readFile(process.env.DBA_JOINED_CONTEXT, 'utf8')));
}

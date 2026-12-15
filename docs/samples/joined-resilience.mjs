// Real local Workers only (B11 J9): token expiry at each sibling, a routine DBA issuer key rotation
// with a DBA outage between the keys, a sibling outage seen by the joined view, and a site event
// that survives its destination's outage. Run by dev-joined.mjs, which can stop and restart Workers.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { issuerSigner, signAccessToken } from '../../packages/verify/src/issuer.js';
import { verifySiteEvent } from '../../packages/verify/src/site-events.js';

const SITES = { hashbin: 'hashbin.org', cronly: 'cronly.org', subetha: 'subetha.us' };

/**
 * @param {object} context the launcher's context (local origins, owner, disposable issuer keys)
 * @param {{ stop(name: string): Promise<void>, start(name: string, vars?: object): Promise<void> }} [control]
 *   present only inside the launcher; without it only the expiry case runs.
 */
export async function verifyJoinedResilience(context, control) {
  for (const site of ['dba', ...Object.keys(SITES)]) {
    const url = new URL(context[site]); assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost');
  }
  const owner = `LocalDev ${context.owner}`;
  const api = async (site, path, method = 'GET', body, expected = 200) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: owner, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.equal(response.status, expected, `${site} ${path}: ${response.status} (${value.code || value.error || 'unexpected response'})`);
    return value;
  };
  const until = async (read, accept, label, ms = 30000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) { const value = await read(); if (accept(value)) return value; await new Promise(resolve => setTimeout(resolve, 500)); }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const keys = [...context.issuer_keys];
  const signerFor = kid => issuerSigner(keys.find(k => k.kid === kid));

  // Sharing on, then the service credential's real record: the tokens below differ from DBA's
  // own only in the field under test, so a refusal is about that field alone.
  await api('dba', '/api/v1/joined', 'POST', { sites: Object.values(SITES) });
  const view = await api('dba', '/api/v1/joined?fresh=1');
  assert.deepEqual(view.errors, []);
  const record = await api('dba', `/api/v1/credentials/${view.service_credential.cid}`);
  const summaryUrl = {};
  for (const [site, name] of Object.entries(SITES)) {
    const metadata = await (await fetch(`${context[site]}/.well-known/dba-site.json`)).json();
    summaryUrl[site] = `${context[site]}${new URL(metadata.summary_url).pathname}`;
    assert.equal(metadata.name, name);
  }
  const token = async (site, { kid = keys.find(k => !k.retired).kid, iat = Math.floor(Date.now() / 1000), nbf = iat, exp = iat + 300, aud = SITES[site] } = {}) =>
    signAccessToken({ iss: context.dba, sub: record.device_id, acct: view.dba_account, aud: [aud], cid: view.service_credential.cid, jti: `svc_${crypto.randomUUID().replaceAll('-', '')}`,
      iat, nbf, exp, ver: 1, svc: 'joined-view', device: { name: 'devicebasedauth.org joined view', kind: 'service' },
      grants: record.grants.map(g => ({ actions: g.actions.filter(a => a.startsWith(`${site}:`)) })).filter(g => g.actions.length),
      status: { status_list: { uri: record.status.uri, idx: record.status.idx } } }, await signerFor(kid));
  const summary = async (site, bearer) => {
    const response = await fetch(summaryUrl[site], { headers: { Authorization: `Bearer ${bearer}` }, signal: AbortSignal.timeout(15000) });
    const body = await response.json().catch(() => ({}));
    return { status: response.status, body };
  };
  const accepted = async (site, bearer, label) => {
    const { status, body } = await summary(site, bearer);
    assert.equal(status, 200, `${site} should accept ${label}: ${status} (${body.code || body.error})`); assert.equal(body.site, SITES[site]);
  };
  const refused = async (site, bearer, label) => {
    const { status, body } = await summary(site, bearer);
    assert.ok(status === 401 || status === 403, `${site} must refuse ${label}: ${status} (${body.code || body.error})`);
  };

  // Expiry: each sibling accepts a current token and refuses the same token expired, not yet
  // valid, or addressed to another sibling.
  const now = Math.floor(Date.now() / 1000);
  for (const site of Object.keys(SITES)) {
    await accepted(site, await token(site), 'a current service token');
    await refused(site, await token(site, { iat: now - 900, exp: now - 600 }), 'an expired service token');
    await refused(site, await token(site, { iat: now, nbf: now + 600, exp: now + 900 }), 'a not-yet-valid service token');
    await refused(site, await token(site, { aud: site === 'hashbin' ? SITES.cronly : SITES.hashbin }), 'a token for another site');
  }
  console.log('joined resilience: all three siblings refuse expired, not-yet-valid and misaddressed service tokens');
  if (!control) { await api('dba', '/api/v1/joined', 'DELETE'); return; }

  // DBA outage: siblings verify from their cached keys and status list, without DBA.
  const oldKid = keys.find(k => !k.retired).kid;
  const beforeRotation = await Promise.all(Object.keys(SITES).map(site => token(site)));
  await control.stop('dba');
  for (const [i, site] of Object.keys(SITES).entries()) await accepted(site, beforeRotation[i], 'a current token while DBA is down');

  // Routine rotation: a new key signs first, the old one stays in the JWKS as retired.
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const newKid = `joined-local-${Date.now()}`;
  keys.splice(0, keys.length, { kid: newKid, jwk: { kty, crv, x, y, d } }, ...keys.map(k => ({ ...k, retired: true })));
  await control.start('dba', { ISSUER_KEYS: JSON.stringify(keys) });
  const published = (await (await fetch(`${context.dba}/.well-known/jwks.json`)).json()).keys.map(k => k.kid);
  assert.ok(published.includes(newKid) && published.includes(oldKid), 'the JWKS lists the new key and the retired one');
  // DBA now signs summary tokens with a kid the siblings have not seen; each must refetch the JWKS.
  // The preceding issuer outage can leave a verifier's documented 30-second fetch backoff.
  // Require recovery after that bounded window while still refusing unverified tokens.
  const rotated = await until(() => api('dba', '/api/v1/joined?fresh=1'), value => value.errors.length === 0, 'siblings to refresh the rotated JWKS', 45000);
  assert.deepEqual(rotated.errors, [], 'every sibling accepts tokens from the new key');
  for (const site of Object.keys(SITES)) {
    await accepted(site, await token(site, { kid: oldKid }), 'a token from the retired key');
    await accepted(site, await token(site, { kid: newKid }), 'a token from the new key');
  }
  console.log('joined resilience: siblings kept verifying through a DBA outage, then accepted the rotated key and kept the retired one');

  // Sibling outage: the joined view keeps the last summary marked stale and names the outage.
  const hashbinBefore = rotated.sites.find(site => site.site === SITES.hashbin);
  await control.stop('hashbin');
  const down = await api('dba', '/api/v1/joined?fresh=1');
  assert.deepEqual(down.errors, [{ site: SITES.hashbin, code: 'upstream_error' }]);
  const stale = down.sites.find(site => site.site === SITES.hashbin);
  assert.equal(stale.stale, true); assert.equal(stale.balance_microdollars, hashbinBefore.balance_microdollars);
  for (const name of [SITES.cronly, SITES.subetha]) assert.equal(down.sites.find(site => site.site === name).stale, undefined);
  // The outage is cached like a summary: polling does not hammer the site that is down.
  assert.deepEqual((await api('dba', '/api/v1/joined')).errors, [{ site: SITES.hashbin, code: 'upstream_error' }]);
  await control.start('hashbin');
  const back = await api('dba', '/api/v1/joined?fresh=1');
  assert.deepEqual(back.errors, []); assert.equal(back.sites.find(site => site.site === SITES.hashbin).stale, undefined);
  await api('dba', '/api/v1/joined', 'DELETE');
  console.log('joined resilience: a Hashbin outage showed as a stale summary and cleared when it came back');

  // Destination outage: a site event sent while Subetha is down arrives on cronly's retry.
  const topic = `rs_${crypto.randomUUID().replaceAll('-', '')}`;
  const messages = async () => {
    const response = await fetch(`${context.subetha}/@joinedowner/${topic}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` }, signal: AbortSignal.timeout(15000) }).catch(() => null);
    if (!response || response.status === 404) { await response?.body?.cancel(); return []; }
    assert.equal(response.status, 200, 'subetha topic read');
    return (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(m => m.event === 'message');
  };
  await api('dba', '/api/v1/joined', 'POST', { sites: Object.values(SITES) });
  await api('dba', '/api/v1/joined?fresh=1');
  await api('dba', '/api/v1/joined/events', 'POST', { topic: `@me/${topic}`, sources: { 'cronly.org': ['run.failed'] }, budget_microdollars_per_month: 1_000_000 });
  await until(() => api('cronly', '/api/dba/link'), status => status.site_events?.includes('run.failed'), 'cronly to receive the signed consent');
  await control.stop('subetha');
  const job = `outage-${crypto.randomUUID().slice(0, 8)}`;
  await api('cronly', `/api/actions/${job}`, 'PUT', { type: 'http', url: 'https://joined-resilience.invalid/', method: 'GET' });
  await api('cronly', `/api/jobs/${job}`, 'PUT', { action: job, cron: null });
  await api('cronly', `/api/jobs/${job}/run`, 'POST', {});
  await new Promise(resolve => setTimeout(resolve, 10000));
  await control.start('subetha');
  const [delivered] = await until(messages, list => list.length > 0, 'the run.failed event after Subetha came back', 150000);
  const jwks = await (await fetch(`${context.cronly}/.well-known/jwks.json`)).json();
  const { payload } = await verifySiteEvent(delivered.message, { jwks, issuer: context.cronly, account: context.owner });
  assert.equal(payload.type, 'run.failed'); assert.equal(payload.data.job, job);
  // Leave no job behind: the docs examples list the account's jobs.
  await api('cronly', `/api/jobs/${job}`, 'DELETE'); await api('cronly', `/api/actions/${job}`, 'DELETE');
  await api('dba', '/api/v1/joined/events', 'DELETE');
  await api('dba', '/api/v1/joined', 'DELETE');
  context.issuer_keys = keys;
  console.log('joined resilience: a run.failed event sent during a Subetha outage arrived on the retry');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DBA_JOINED_CONTEXT;
  if (!path) { console.log('Skipped: start the stack with npm run dev:joined, then set DBA_JOINED_CONTEXT.'); process.exit(0); }
  await verifyJoinedResilience(JSON.parse(await readFile(path, 'utf8')));
}

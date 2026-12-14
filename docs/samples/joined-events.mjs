// Real local Workers only: DBA consent, its signed notice to cronly, a real cronly run, a DBA
// publish token and a signed site event delivered to the owner's real subetha topic; then a real
// deposit's balance.deposited, whose receipt makes DBA's joined view refresh cronly at once; then a
// real Hashbin upload's content.published, signed with Hashbin's own key.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { verifySiteEvent } from '../../packages/verify/src/site-events.js';

/** Turn site events on for cronly run failures, see one arrive signed, turn them off. */
export async function verifyJoinedEvents(context) {
  for (const site of ['dba', 'hashbin', 'cronly', 'subetha']) {
    const url = new URL(context[site]); assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost');
  }
  const owner = `LocalDev ${context.owner}`;
  const api = async (site, path, method = 'GET', body, { auth = owner, expected = 200 } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: auth, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.equal(response.status, expected, `${site} ${path}: ${response.status} (${value.code || value.error || 'unexpected response'})`);
    return value;
  };
  const until = async (read, accept, label, ms = 30000) => {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      const value = await read(); if (accept(value)) return value;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const name = `ev_${crypto.randomUUID().replaceAll('-', '')}`;
  const messages = async () => {
    const response = await fetch(`${context.subetha}/@joinedowner/${name}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` }, signal: AbortSignal.timeout(15000) });
    // subetha answers 404 for a topic nothing was published to yet.
    if (response.status === 404) { await response.body?.cancel(); return []; }
    assert.equal(response.status, 200, 'subetha topic read');
    return (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(m => m.event === 'message');
  };

  // The joined view must show cronly and subetha (with its handle) before events can be chosen.
  await api('dba', '/api/v1/joined', 'POST', { sites: ['hashbin.org', 'cronly.org', 'subetha.us'] });
  await api('dba', '/api/v1/joined?fresh=1');
  const consent = await api('dba', '/api/v1/joined/events', 'POST', { topic: `@me/${name}`, sources: { 'cronly.org': ['run.failed', 'balance.deposited'], 'hashbin.org': ['content.published'] }, budget_microdollars_per_month: 1_000_000 });
  assert.equal(consent.topic, `@joinedowner/${name}`, '@me/ resolves to the linked subetha handle');
  await until(() => api('cronly', '/api/dba/link'), status => status.site_events?.includes('run.failed') && status.site_events.includes('balance.deposited'), 'cronly to receive the signed consent');
  await until(() => api('hashbin', '/api/auth/dba/link'), status => status.site_events?.includes('content.published'), 'hashbin to receive the signed consent');

  // A real run that fails (RFC 6761: .invalid never resolves), settled and published by cronly.
  const job = async suffix => {
    const jobName = `events-${suffix}-${crypto.randomUUID().slice(0, 8)}`;
    await api('cronly', `/api/actions/${jobName}`, 'PUT', { type: 'http', url: 'https://joined-events.invalid/', method: 'GET' });
    await api('cronly', `/api/jobs/${jobName}`, 'PUT', { action: jobName, cron: null });
    await api('cronly', `/api/jobs/${jobName}/run`, 'POST', {});
    return jobName;
  };
  const failing = await job('on');
  const [delivered] = await until(messages, list => list.length > 0, 'the run.failed event on subetha', 60000);
  const jwks = await (await fetch(`${context.cronly}/.well-known/jwks.json`)).json();
  const { payload } = await verifySiteEvent(delivered.message, { jwks, issuer: context.cronly, account: context.owner });
  assert.equal(payload.type, 'run.failed'); assert.equal(payload.data.job, failing); assert.equal(payload.data.outcome, 'failure');
  assert.equal(new URL(context.cronly).origin, payload.iss);
  await assert.rejects(verifySiteEvent(delivered.message, { jwks, issuer: context.cronly, account: 'someone-else' }), { code: 'wrong_account' });

  // A deposit publishes balance.deposited; its receipt marks DBA's cached cronly summary stale, so the
  // next (non-fresh) joined read shows the new balance instead of the 60-second-old one.
  const cronlyBalance = () => api('dba', '/api/v1/joined').then(view => view.sites.find(site => site.site === 'cronly.org'));
  const before = await cronlyBalance();
  assert.equal((await api('dba', '/api/v1/joined')).cached, true, 'the joined view is cached before the deposit');
  await api('cronly', '/api/dev/deposit', 'POST', { amount_microdollars: 2_000_000 });
  const deposited = await until(messages, list => list.length > 1, 'the balance.deposited event on subetha', 60000);
  const { payload: deposit } = await verifySiteEvent(deposited[1].message, { jwks, issuer: context.cronly, account: context.owner });
  assert.equal(deposit.type, 'balance.deposited'); assert.equal(deposit.data.amount_microdollars, 2_000_000);
  const after = await until(cronlyBalance, site => site.balance_microdollars !== before.balance_microdollars, 'DBA to refresh cronly after the receipt', 15000);
  // cronly also charged the event and its normal read for the refreshed summary.
  assert.ok(after.balance_microdollars > before.balance_microdollars + 1_900_000 && after.balance_microdollars <= deposit.data.balance_microdollars, 'the refreshed summary includes the deposit');

  // A real Hashbin upload publishes content.published from its profile alarm, signed by Hashbin.
  const upload = async text => {
    const response = await fetch(`${context.hashbin}/api/content?retention_months=1`, { method: 'POST', headers: { Authorization: owner, 'Content-Type': 'text/plain' }, body: text, signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.ok(response.ok, `hashbin upload: ${response.status} (${value.error || 'unexpected response'})`);
    return value.cid;
  };
  const cid = await upload(`joined events ${name}`);
  const published = await until(messages, list => list.length > 2, 'the content.published event on subetha', 60000);
  const hashbinJwks = await (await fetch(`${context.hashbin}/.well-known/jwks.json`)).json();
  const { payload: content } = await verifySiteEvent(published[2].message, { jwks: hashbinJwks, issuer: 'https://hashbin.org', account: context.owner });
  assert.equal(content.type, 'content.published'); assert.equal(content.data.cid, cid);
  await assert.rejects(verifySiteEvent(published[2].message, { jwks, issuer: 'https://hashbin.org', account: context.owner }), 'cronly\'s key cannot verify a Hashbin event');

  // Stopping revokes the record and tells both sites; a later failure or upload publishes nothing.
  await api('dba', '/api/v1/joined/events', 'DELETE');
  await until(() => api('cronly', '/api/dba/link'), status => Array.isArray(status.site_events) && status.site_events.length === 0, 'cronly to receive the withdrawal');
  await until(() => api('hashbin', '/api/auth/dba/link'), status => Array.isArray(status.site_events) && status.site_events.length === 0, 'hashbin to receive the withdrawal');
  await job('off');
  await upload(`after withdrawal ${name}`);
  await new Promise(resolve => setTimeout(resolve, 5000));
  assert.equal((await messages()).length, 3, 'no event after site events stopped');
  console.log('joined events: signed consent, real run.failed, balance.deposited and Hashbin content.published verified on subetha, receipt refreshed the joined view, withdrawal honored by both sites');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DBA_JOINED_CONTEXT;
  if (!path) { console.log('Skipped: start the stack with npm run dev:joined, then set DBA_JOINED_CONTEXT.'); process.exit(0); }
  await verifyJoinedEvents(JSON.parse(await readFile(path, 'utf8')));
}

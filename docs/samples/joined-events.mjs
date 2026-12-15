// Real local Workers only: DBA consent, its signed notice to cronly, a real cronly run, a DBA
// publish token and a signed site event delivered to the owner's real subetha topic; then a run that
// takes cronly below $1, whose balance.low receipt makes DBA's joined view refresh cronly at once;
// then a real Hashbin upload's content.published, signed with Hashbin's own key. (cronly's deposits
// moved to tally, so it no longer publishes balance.deposited.)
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
  const consent = await api('dba', '/api/v1/joined/events', 'POST', { topic: `@me/${name}`, sources: { 'cronly.org': ['run.failed', 'balance.low'], 'hashbin.org': ['content.published'] }, budget_microdollars_per_month: 1_000_000 });
  assert.equal(consent.topic, `@joinedowner/${name}`, '@me/ resolves to the linked subetha handle');
  await until(() => api('cronly', '/api/dba/link'), status => status.site_events?.includes('run.failed') && status.site_events.includes('balance.low'), 'cronly to receive the signed consent');
  await until(() => api('hashbin', '/api/auth/dba/link'), status => status.site_events?.includes('content.published'), 'hashbin to receive the signed consent');

  // A real run that fails (RFC 6761: .invalid never resolves), settled and published by cronly.
  const jobs = [];
  const job = async suffix => {
    const jobName = `events-${suffix}-${crypto.randomUUID().slice(0, 8)}`;
    await api('cronly', `/api/actions/${jobName}`, 'PUT', { type: 'http', url: 'https://joined-events.invalid/', method: 'GET' });
    await api('cronly', `/api/jobs/${jobName}`, 'PUT', { action: jobName, cron: null });
    await api('cronly', `/api/jobs/${jobName}/run`, 'POST', {});
    jobs.push(jobName);
    return jobName;
  };
  const failing = await job('on');
  const [delivered] = await until(messages, list => list.length > 0, 'the run.failed event on subetha', 60000);
  const jwks = await (await fetch(`${context.cronly}/.well-known/jwks.json`)).json();
  const { payload } = await verifySiteEvent(delivered.message, { jwks, issuer: context.cronly, account: context.owner });
  assert.equal(payload.type, 'run.failed'); assert.equal(payload.data.job, failing); assert.equal(payload.data.outcome, 'failure');
  assert.equal(new URL(context.cronly).origin, payload.iss);
  await assert.rejects(verifySiteEvent(delivered.message, { jwks, issuer: context.cronly, account: 'someone-else' }), { code: 'wrong_account' });

  // Events after the first arrive in no fixed order: find each by its type.
  const ofType = async (list, type, jwksFor, issuer) => {
    for (const item of list) {
      const { payload } = await verifySiteEvent(item.message, { jwks: jwksFor, issuer, account: context.owner }).catch(() => ({}));
      if (payload?.type === type) return payload;
    }
    return null;
  };
  const eventOf = (type, jwksFor, issuer, label) => until(async () => ofType(await messages(), type, jwksFor, issuer), Boolean, label, 60000);

  // cronly's balance is the owner's cronly allowance in tally. Lowering it (the local fake tally,
  // as a spend elsewhere would), letting cronly re-read it, and running a job takes spendable credit below $1: cronly publishes
  // balance.low, whose receipt marks DBA's cached cronly summary stale, so the next (non-fresh)
  // joined read shows the new balance instead of the 60-second-old one.
  const cronlyBalance = () => api('dba', '/api/v1/joined').then(view => view.sites.find(site => site.site === 'cronly.org'));
  const before = await cronlyBalance();
  assert.equal((await api('dba', '/api/v1/joined')).cached, true, 'the joined view is cached before the balance falls');
  const tally = context.tallies.cronly; const hold = tally.hold(context.owner);
  tally.setHold(context.owner, 900_000);
  // A local deposit makes cronly re-read its allowance from tally (1 µ$ keeps it below $1).
  await api('cronly', '/api/dev/deposit', 'POST', { amount_microdollars: 1 });
  await job('low');
  const low = await eventOf('balance.low', jwks, context.cronly, 'the balance.low event on subetha');
  assert.ok(low.data.balance_microdollars < 1_000_000 && low.data.threshold_microdollars === 1_000_000);
  const after = await until(cronlyBalance, site => site.balance_microdollars !== before.balance_microdollars, 'DBA to refresh cronly after the receipt', 15000);
  assert.ok(after.balance_microdollars < 1_000_000, 'the refreshed summary shows the lower balance');
  tally.setHold(context.owner, hold);
  await api('cronly', '/api/dev/deposit', 'POST', { amount_microdollars: 1 });

  // A real Hashbin upload publishes content.published from its profile alarm, signed by Hashbin.
  const upload = async text => {
    const response = await fetch(`${context.hashbin}/api/content?retention_months=1`, { method: 'POST', headers: { Authorization: owner, 'Content-Type': 'text/plain' }, body: text, signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.ok(response.ok, `hashbin upload: ${response.status} (${value.error || 'unexpected response'})`);
    return value.cid;
  };
  const cid = await upload(`joined events ${name}`);
  const hashbinJwks = await (await fetch(`${context.hashbin}/.well-known/jwks.json`)).json();
  const content = await eventOf('content.published', hashbinJwks, 'https://hashbin.org', 'the content.published event on subetha');
  assert.equal(content.data.cid, cid);
  assert.equal(await ofType(await messages(), 'content.published', jwks, 'https://hashbin.org'), null, 'cronly\'s key cannot verify a Hashbin event');

  // Stopping revokes the record and tells both sites; a later failure or upload publishes nothing.
  await api('dba', '/api/v1/joined/events', 'DELETE');
  await until(() => api('cronly', '/api/dba/link'), status => Array.isArray(status.site_events) && status.site_events.length === 0, 'cronly to receive the withdrawal');
  await until(() => api('hashbin', '/api/auth/dba/link'), status => Array.isArray(status.site_events) && status.site_events.length === 0, 'hashbin to receive the withdrawal');
  await job('off');
  await upload(`after withdrawal ${name}`);
  const stopped = (await messages()).length;
  await new Promise(resolve => setTimeout(resolve, 5000));
  assert.equal((await messages()).length, stopped, 'no event after site events stopped');
  // Leave no job behind: the docs examples list the account's jobs.
  for (const jobName of jobs) { await api('cronly', `/api/jobs/${jobName}`, 'DELETE'); await api('cronly', `/api/actions/${jobName}`, 'DELETE'); }
  console.log('joined events: signed consent, real run.failed, balance.low and Hashbin content.published verified on subetha, receipt refreshed the joined view, withdrawal honored by both sites');
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.env.DBA_JOINED_CONTEXT;
  if (!path) { console.log('Skipped: start the stack with npm run dev:joined, then set DBA_JOINED_CONTEXT.'); process.exit(0); }
  await verifyJoinedEvents(JSON.parse(await readFile(path, 'utf8')));
}

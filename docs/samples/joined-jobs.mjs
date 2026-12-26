// Real local Workers only: no synthetic issuer, transport, queue or revocation callback.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/** Exercise one broker identity across real sibling calls, renewal, revocation and deletion. */
export async function verifyJoinedJobs(context) {
  for (const site of ['dba', 'hashbin', 'cronly', 'subetha']) {
    const url = new URL(context[site]); assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost');
  }
  const authorization = `LocalDev ${context.owner}`;
  const api = async (site, path, method = 'GET', body, { id, auth = authorization, expected = 200 } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: auth, 'Content-Type': 'application/json', ...(id ? { 'Idempotency-Key': id } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.equal(response.status, expected, `${site} ${path}: ${response.status} (${value.code || value.error || 'unexpected response'})`);
    return value;
  };
  const until = async (read, accept, label) => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) {
      const value = await read(); if (accept(value)) return value;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    throw new Error(`Timed out waiting for ${label}`);
  };
  const noPrivate = value => assert(!/poll_token|ciphertext|verified_payload|private_jwk|"credential"/.test(JSON.stringify(value)), 'Cronly returned private broker state');
  const name = `joined-job-${crypto.randomUUID()}`;
  const actionPath = `/api/actions/${name}`; const jobPath = `/api/jobs/${name}`; const brokerPath = `${jobPath}/dba`;
  const topic = `@joinedowner/joined_${crypto.randomUUID().replaceAll('-', '')}`;
  const message = `Real joined job ${crypto.randomUUID()} ${'x'.repeat(160)}`;
  const access = { aud: ['hashbin.org', 'subetha.us'], grants: [
    { actions: ['hashbin:content:write'], limits: { spend_usd_per_month: 1 } },
    { actions: ['subetha:publish'], resources: [topic], limits: { spend_usd_per_month: 1 } }
  ], lifetime_seconds: 3600 };
  await api('cronly', actionPath, 'PUT', { type: 'http', url: 'https://hashbin.org/api/content', method: 'POST', headers: { Authorization: '{{dba.hashbin.org}}', 'Content-Type': 'text/plain' }, body: message });
  await api('cronly', jobPath, 'PUT', { action: name, cron: null, budget: { month: 100000 } });
  let jobPrice = 0;
  const setup = async () => {
    const before = await api('cronly', '/api/account');
    // cronly's own job-broker price (100 µ$ before its tally move, 102 since): read it from the quote, and check the charge matches it.
    const preview = await api('cronly', `${brokerPath}?dry_run=1`, 'POST', { access }); assert(Number.isInteger(preview.quote_microdollars) && preview.quote_microdollars > 0); jobPrice = preview.quote_microdollars;
    const pending = await api('cronly', brokerPath, 'POST', { access }, { id: crypto.randomUUID() }); noPrivate(pending);
    assert.equal(pending.status, 'pending'); assert.equal(pending.cost_microdollars, jobPrice);
    const url = new URL(pending.approval_url); assert.equal(url.origin, context.dba);
    const ticket = url.hash.slice(1);
    const described = await api('dba', '/api/v1/enrollments/describe', 'POST', { request: ticket });
    assert.equal(described.requested_by, 'https://cronly.org'); assert.equal(described.requested_account, context.owner);
    assert.equal(described.device.kind, 'server'); assert.equal(described.device.name, `cronly.org job ${name}`);
    assert.deepEqual(described.revocation_observers, ['cronly.org']);
    await api('dba', '/api/v1/enrollments/approve', 'POST', { request: ticket }, { auth: 'LocalDev joined-intruder', expected: 409 });
    const approved = await api('dba', '/api/v1/enrollments/approve', 'POST', { request: ticket });
    const active = await api('cronly', `${brokerPath}/finish`, 'POST', {}, { id: crypto.randomUUID() }); noPrivate(active);
    assert.equal(active.status, 'active'); assert.equal(active.cid, approved.cid);
    assert.equal(before.balance_microdollars - (await api('cronly', '/api/account')).balance_microdollars, 2 * jobPrice); // the pending request and its finish
    assert.deepEqual((await api('cronly', '/api/config')).config.secrets, {}, 'Broker keys must not become customer secrets');
    return { active, approved };
  };
  let lastRunAt = 0;
  const execute = async credential => {
    // The real per-job one-minute limit still applies when its action changes audience.
    const waitUntil = lastRunAt + 61000;
    if (Date.now() < waitUntil) console.log('Waiting for the real per-job one-minute run limit before the second sibling call.');
    while (Date.now() < waitUntil) await new Promise(resolve => setTimeout(resolve, Math.min(1000, waitUntil - Date.now())));
    const preview = await api('cronly', `${jobPath}/run?dry_run=1`, 'POST', {});
    // cronly's run price plus its DBA proof allowance (99 µ$ before its tally move, 106 since):
    // a positive quote above the proof allowance alone; the balance checks below hold the charge to it.
    assert(Number.isInteger(preview.quote_microdollars) && preview.quote_microdollars > 22, `Run includes the proof allowance (quoted ${preview.quote_microdollars} µ$)`);
    const queued = await api('cronly', `${jobPath}/run`, 'POST', {}, { id: crypto.randomUUID() });
    lastRunAt = Date.now();
    const id = queued.run?.id || queued.id; assert(id, 'Run must have an identity');
    const result = await until(() => api('cronly', `/api/runs/${encodeURIComponent(id)}`), value => !['queued', 'running'].includes(value.result.status), 'real sibling job result');
    assert.equal(result.result.status, 'success', `HTTP ${result.result.http_status}: ${result.result.output?.text || result.result.error}`);
    assert(!JSON.stringify(result).includes(credential), 'Run log exposed the issued credential');
    assert(!/"DPoP"\s*:/i.test(JSON.stringify(result)), 'Run log exposed a proof header');
    return result.result;
  };
  const { active, approved } = await setup();
  const hashBefore = await api('hashbin', '/api/balance');
  const uploaded = await execute(approved.credential); assert.equal(uploaded.http_status, 201);
  const content = JSON.parse(uploaded.output.text); assert(content.cid); assert(content.cost_cents > 0);
  const hashAfter = await api('hashbin', '/api/balance');
  // Hashbin charges parts of a cent and rounds cost_cents up, so the charge is checked in µ$ (whole cents from a Hashbin without it).
  const unit = content.cost_microdollars === undefined ? 'cents' : 'microdollars';
  assert.equal(hashBefore[`balance_${unit}`] - hashAfter[`balance_${unit}`], content[`cost_${unit}`], `Hashbin's charge in ${unit}`);
  await api('cronly', actionPath, 'PUT', { type: 'http', url: `https://subetha.us/${topic}`, method: 'POST', headers: { Authorization: '{{dba.subetha.us}}', 'Content-Type': 'text/plain' }, body: message });
  const sent = await execute(approved.credential); assert.equal(sent.http_status, 200);
  const inboxResponse = await fetch(`${context.subetha}/${topic}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` }, signal: AbortSignal.timeout(10000) });
  assert.equal(inboxResponse.status, 200); assert((await inboxResponse.text()).includes(message));
  const { prices: dbaPrices } = await api('dba', '/api/public/config');
  assert(Number.isSafeInteger(dbaPrices.renew));
  const rootBefore = await api('dba', '/api/v1/account'); const cronBefore = await api('cronly', '/api/account');
  const prior = await api('dba', `/api/v1/credentials/${active.cid}`); const renewalId = crypto.randomUUID();
  let renewed;
  for (let attempt = 0; attempt < 3; attempt++) {
    renewed = await api('cronly', `${brokerPath}/renew`, 'POST', {}, { id: renewalId }); noPrivate(renewed);
    if (!renewed.maintenance_operation_id) break;
  }
  assert.equal(renewed.status, 'active'); assert(!renewed.maintenance_operation_id, 'Renewal did not finish within its nonce/retry budget');
  const next = await api('dba', `/api/v1/credentials/${active.cid}`); assert.notEqual(next.jti, prior.jti);
  assert.equal(next.device_id, prior.device_id); assert.equal(renewed.jkt, active.jkt);
  assert.equal(rootBefore.balance_microdollars - (await api('dba', '/api/v1/account')).balance_microdollars, dbaPrices.renew);
  assert.equal(cronBefore.balance_microdollars - (await api('cronly', '/api/account')).balance_microdollars, jobPrice);
  await api('dba', `/api/v1/credentials/${active.cid}`, 'DELETE');
  await until(() => api('cronly', brokerPath), value => value.status === 'needs_reapproval', 'real signed revocation callback');
  await api('cronly', `${jobPath}/run`, 'POST', {}, { expected: 409 });
  assert.equal((await api('cronly', brokerPath, 'DELETE')).status, 'retired');
  assert(!(await api('cronly', '/api/job-keys')).items.some(item => item.name === name));
  const second = await setup();
  // Deliver through Subetha's actual prepaid queue and HMAC transport into this live broker job.
  const trigger = await api('cronly', `${jobPath}/triggers`, 'POST', { verify: { subetha: true } }, { id: crypto.randomUUID() });
  assert(trigger.subetha_secret?.startsWith('ses_cronly_'));
  const triggerUrl = new URL(trigger.url); assert.equal(triggerUrl.origin, context.cronly);
  const endpoint = await api('subetha', '/v1/endpoints', 'POST', { kind: 'webhook', format: 'cronly', address: `https://cronly.org${triggerUrl.pathname}`, secret: trigger.subetha_secret }, { auth: `Bearer ${context.subetha_token}`, expected: 201 });
  assert.equal(endpoint.format, 'cronly'); assert(!endpoint.secret);
  const sourceTopic = `@joinedowner/trigger_${crypto.randomUUID().replaceAll('-', '')}`;
  await api('subetha', `/${sourceTopic}`, 'POST', { topic: sourceTopic, message: 'Initialize owned topic' }, { auth: `Bearer ${context.subetha_token}` });
  const subscription = await api('subetha', '/v1/subscriptions', 'POST', { topic: sourceTopic, endpoint_id: endpoint.id }, { auth: `Bearer ${context.subetha_token}`, expected: 201 });
  while (Date.now() < lastRunAt + 61000) await new Promise(resolve => setTimeout(resolve, Math.min(1000, lastRunAt + 61000 - Date.now())));
  const published = await api('subetha', `/${sourceTopic}`, 'POST', { topic: sourceTopic, message: 'Real signed transport delivery' }, { auth: `Bearer ${context.subetha_token}` });
  const hookId = `${context.owner}:${name}:webhook:${trigger.id}:se:${published.id}`;
  const hookResult = await until(async () => {
    const list = await api('cronly', `/api/runs?job=${name}`);
    if (!list.items.some(item => item.id === hookId && !['queued', 'running'].includes(item.status))) return null;
    return api('cronly', `/api/runs/${encodeURIComponent(hookId)}`);
  }, value => value?.result?.status === 'success', 'actual Subetha signed delivery and triggered sibling publish');
  assert.equal(hookResult.result.trigger, 'webhook'); assert.equal(hookResult.result.http_status, 200);
  const triggerList = await api('cronly', `${jobPath}/triggers`);
  assert.equal(triggerList.items.find(item => item.id === trigger.id).verify, 'subetha');
  assert(!JSON.stringify(triggerList).includes(trigger.subetha_secret));
  await api('cronly', `${jobPath}/triggers/${trigger.id}`, 'DELETE');
  await api('subetha', `/v1/subscriptions/${subscription.id}`, 'DELETE', undefined, { auth: `Bearer ${context.subetha_token}` });
  await api('subetha', `/v1/endpoints/${endpoint.id}`, 'DELETE', undefined, { auth: `Bearer ${context.subetha_token}` });
  await api('cronly', jobPath, 'DELETE');
  await until(() => api('cronly', brokerPath), value => value.status === 'retired', 'queued deletion cleanup');
  assert.equal((await api('dba', `/api/v1/credentials/${second.active.cid}`)).state, 'revoked');
  await api('cronly', actionPath, 'DELETE');
  console.log('ok real job enrollment/account pin, Hashbin upload, Subetha publish and signed trigger delivery, renewal/nonce, signed revocation and queued deletion cleanup');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.env.DBA_JOINED_CONTEXT, 'Start scripts/dev-joined.mjs first');
  await verifyJoinedJobs(JSON.parse(await readFile(process.env.DBA_JOINED_CONTEXT, 'utf8')));
}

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
  const setup = async () => {
    const before = await api('cronly', '/api/account');
    const preview = await api('cronly', `${brokerPath}?dry_run=1`, 'POST', { access }); assert.equal(preview.quote_microdollars, 100);
    const pending = await api('cronly', brokerPath, 'POST', { access }, { id: crypto.randomUUID() }); noPrivate(pending);
    assert.equal(pending.status, 'pending'); assert.equal(pending.cost_microdollars, 100);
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
    assert.equal(before.balance_microdollars - (await api('cronly', '/api/account')).balance_microdollars, 200);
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
    assert.equal(preview.quote_microdollars, 99, 'Run includes the 20 µ$ proof allowance');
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
  const hashAfter = await api('hashbin', '/api/balance'); assert.equal(hashBefore.balance_cents - hashAfter.balance_cents, content.cost_cents);
  await api('cronly', actionPath, 'PUT', { type: 'http', url: `https://subetha.us/${topic}`, method: 'POST', headers: { Authorization: '{{dba.subetha.us}}', 'Content-Type': 'text/plain' }, body: message });
  const sent = await execute(approved.credential); assert.equal(sent.http_status, 200);
  const inboxResponse = await fetch(`${context.subetha}/${topic}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` }, signal: AbortSignal.timeout(10000) });
  assert.equal(inboxResponse.status, 200); assert((await inboxResponse.text()).includes(message));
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
  assert.equal(rootBefore.balance_microdollars - (await api('dba', '/api/v1/account')).balance_microdollars, 25);
  assert.equal(cronBefore.balance_microdollars - (await api('cronly', '/api/account')).balance_microdollars, 100);
  await api('dba', `/api/v1/credentials/${active.cid}`, 'DELETE');
  await until(() => api('cronly', brokerPath), value => value.status === 'needs_reapproval', 'real signed revocation callback');
  await api('cronly', `${jobPath}/run`, 'POST', {}, { expected: 409 });
  assert.equal((await api('cronly', brokerPath, 'DELETE')).status, 'retired');
  assert(!(await api('cronly', '/api/job-keys')).items.some(item => item.name === name));
  const second = await setup();
  await api('cronly', jobPath, 'DELETE');
  await until(() => api('cronly', brokerPath), value => value.status === 'retired', 'queued deletion cleanup');
  assert.equal((await api('dba', `/api/v1/credentials/${second.active.cid}`)).state, 'revoked');
  await api('cronly', actionPath, 'DELETE');
  console.log('ok real job enrollment/account pin, Hashbin upload, Subetha publish, renewal/nonce, signed revocation and queued deletion cleanup');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.env.DBA_JOINED_CONTEXT, 'Start scripts/dev-joined.mjs first');
  await verifyJoinedJobs(JSON.parse(await readFile(process.env.DBA_JOINED_CONTEXT, 'utf8')));
}

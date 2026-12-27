// Long Claude Managed Agents sessions finished by Anthropic's webhooks instead of polling, on the
// real four-site stack (task B17 VX10/VX4(b), anthropic_integration.md §13.2):
//   1. A Cronly job starts a session through DBA's broker with `wait: false`.
//   2. Anthropic's webhook (signed here with the Console's whsec_ secret, as Anthropic would)
//      reaches a Subetha ingest source, which verifies it and republishes a thin event on the
//      owner's topic tagged with its type.
//   3. A subscription filtered to `session.status_idle` delivers it to a second Cronly job's
//      trigger, whose `agent_session` action in `mode: "result"` reads the session and its events
//      through the broker and finishes with the agent's last message. A `session.status_running`
//      delivery is filtered out by Subetha and runs nothing.
// Anthropic's STS and Sessions API are the fakes in scripts/sample-vendors.mjs.
import assert from 'node:assert/strict';
import { newWebhookSecret, signStandardWebhook } from '../../packages/verify/src/standard-webhooks.js';

/** Run the proof against a running `scripts/dev-joined.mjs` stack. */
export async function verifyJoinedSessionWebhooks(context, vendors) {
  const owner = `LocalDev ${context.owner}`; const subethaOwner = `Bearer ${context.subetha_token}`;
  const api = async (site, path, method = 'GET', body, { id, auth = owner, expected = 200, headers = {} } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: auth, 'Content-Type': 'application/json', ...(id ? { 'Idempotency-Key': id } : {}), ...headers },
      ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json().catch(() => ({}));
    assert.equal(response.status, expected, `${site} ${method} ${path}: ${response.status} (${value.code || value.error || JSON.stringify(value).slice(0, 200)})`);
    return value;
  };
  const until = async (read, accept, label, ms = 45000) => {
    const deadline = Date.now() + ms; let value;
    while (Date.now() < deadline) { value = await read(); if (accept(value)) return value; await new Promise(resolve => setTimeout(resolve, 500)); }
    assert.fail(`${label} did not happen: ${JSON.stringify(value)?.slice(0, 300)}`);
  };
  const config = await (await fetch(`${context.dba}/api/public/config`)).json();
  const link = await api('dba', '/api/v1/links', 'POST', { provider: 'anthropic', name: 'Session webhook proof', target: { organization_id: 'org_webhookproof', federation_rule_id: 'fdrl_test1234' } });
  vendors.apply(link.setup.snippets.console);
  assert.equal((await api('dba', `/api/v1/links/${link.id}/verify`, 'POST', {})).verified, true);

  const agent = `agent_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`;
  const suffix = crypto.randomUUID().slice(0, 8);
  const starter = `session-start-${suffix}`; const finisher = `session-finish-${suffix}`;
  const access = { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: [`claude-agents/${agent}`], limits: { spend_usd_per_month: 0.01 } }], lifetime_seconds: 3600 };
  const job = async (name, action) => {
    await api('cronly', `/api/actions/${name}`, 'PUT', action);
    await api('cronly', `/api/jobs/${name}`, 'PUT', { action: name, cron: null, budget: { month: 100000 } });
    const pending = await api('cronly', `/api/jobs/${name}/dba`, 'POST', { access }, { id: crypto.randomUUID() });
    await api('dba', '/api/v1/enrollments/approve', 'POST', { request: new URL(pending.approval_url).hash.slice(1) });
    assert.equal((await api('cronly', `/api/jobs/${name}/dba/finish`, 'POST', {}, { id: crypto.randomUUID() })).status, 'active');
  };
  const finished = id => until(() => api('cronly', `/api/runs/${encodeURIComponent(id)}`).catch(() => null), value => value && !['queued', 'running'].includes(value.result?.status), `cronly run ${id}`);

  const topic = `@joinedowner/claude_${suffix}`;
  let ingest; const subscriptions = []; let endpoint;
  try {
    // 1. Start without waiting: the run ends with the session still running at Anthropic.
    await job(starter, { type: 'agent_session', provider: 'anthropic', agent, environment_id: 'env_webhookproof', prompt: 'Long triage for {{job.name}}.', wait: false, link: link.id });
    const queued = await api('cronly', `/api/jobs/${starter}/run`, 'POST', { input: { alert: 'disk at 99%' } }, { id: crypto.randomUUID() });
    const startId = queued.run?.id || queued.id;
    const startRun = await finished(startId);
    assert.equal(startRun.result.status, 'success', startRun.result.error);
    const started = JSON.parse(startRun.result.output.text);
    assert.deepEqual([started.status, started.message], ['running', null]);

    // 2. The owner's Subetha topic, an ingest source holding the Console's secret, and the
    // finishing job's trigger subscribed to finished sessions only.
    await api('subetha', `/${topic}`, 'POST', { topic, message: 'Claude session events' }, { auth: subethaOwner });
    const secret = newWebhookSecret();
    ingest = await api('subetha', '/v1/ingest-sources', 'POST', { provider: 'anthropic', topic, name: 'Claude Console', secret }, { auth: subethaOwner, expected: 201 });
    assert(!JSON.stringify(ingest).includes(secret), 'Subetha echoed the vendor secret');
    await job(finisher, { type: 'agent_session', provider: 'anthropic', mode: 'result', agent });
    const trigger = await api('cronly', `/api/jobs/${finisher}/triggers`, 'POST', { verify: { subetha: true } }, { id: crypto.randomUUID() });
    endpoint = await api('subetha', '/v1/endpoints', 'POST', { kind: 'webhook', format: 'cronly', address: `https://cronly.org${new URL(trigger.url).pathname}`, secret: trigger.subetha_secret }, { auth: subethaOwner, expected: 201 });
    for (const type of ['session.status_idle', 'session.status_terminated']) {
      subscriptions.push(await api('subetha', '/v1/subscriptions', 'POST', { topic, endpoint_id: endpoint.id, filter: { tags: ['anthropic', type] } }, { auth: subethaOwner, expected: 201 }));
    }

    // 3. Anthropic's deliveries, signed as Standard Webhooks: running (filtered out), then idle.
    const deliver = async (type, n) => {
      const body = JSON.stringify({ type, id: `evt_${suffix}${n}`, created_at: new Date().toISOString(), data: { type: 'session', id: started.session_id } });
      const headers = await signStandardWebhook({ secret, id: `msg_${suffix}${n}`, timestamp: Math.floor(Date.now() / 1000), body });
      const response = await fetch(new URL(new URL(ingest.url).pathname, context.subetha), { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body });
      assert.equal(response.status, 202, `Subetha ingest answered ${response.status}`);
      return (await response.json()).id;
    };
    const forged = await fetch(new URL(new URL(ingest.url).pathname, context.subetha), { method: 'POST', headers: { ...(await signStandardWebhook({ secret: newWebhookSecret(), id: 'msg_forged', timestamp: Math.floor(Date.now() / 1000), body: '{}' })), 'Content-Type': 'application/json' }, body: '{}' });
    assert.equal(forged.status, 401, 'Subetha accepted a delivery signed with another secret');
    const running = await deliver('session.status_running', 1);
    const idle = await deliver('session.status_idle', 2);
    const hookId = id => `${context.owner}:${finisher}:webhook:${trigger.id}:se:${id}`;
    const result = await finished(hookId(idle));
    assert.equal(result.result.status, 'success', `result run: ${result.result.error}`);
    const output = JSON.parse(result.result.output.text);
    assert.deepEqual({ session_id: output.session_id, status: output.status, stop_reason: output.stop_reason, started_by: output.started_by },
      { session_id: started.session_id, status: 'idle', stop_reason: 'end_turn', started_by: { job: starter, run: startId } });
    assert.match(output.message, new RegExp(`^Fake agent heard: Long triage for ${starter}\\.`));
    // Two broker reads (session, events), each a DBA broker fee.
    assert.equal(JSON.parse(result.run.response_headers)['dba-cost-microdollars-total'], String(2 * config.prices.broker_fee));
    const runs = await api('cronly', `/api/runs?job=${finisher}`);
    assert(!runs.items.some(item => item.id === hookId(running)), 'Subetha delivered the running event past the tag filter');
    console.log(`Session webhooks: ${started.session_id} started by ${starter} without waiting, finished by ${finisher} from Anthropic's idle webhook through Subetha; DBA fees ${2 * config.prices.broker_fee} µ$.`);
  } finally {
    for (const subscription of subscriptions) await api('subetha', `/v1/subscriptions/${subscription.id}`, 'DELETE', undefined, { auth: subethaOwner }).catch(() => {});
    if (endpoint) await api('subetha', `/v1/endpoints/${endpoint.id}`, 'DELETE', undefined, { auth: subethaOwner }).catch(() => {});
    if (ingest) await api('subetha', `/v1/ingest-sources/${ingest.id}`, 'DELETE', undefined, { auth: subethaOwner }).catch(() => {});
    for (const name of [starter, finisher]) await api('cronly', `/api/jobs/${name}`, 'DELETE').catch(() => {});
    await api('dba', `/api/v1/links/${link.id}`, 'DELETE').catch(() => {});
  }
}

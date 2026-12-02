// Real DBA and Cronly Workers (STATUS B17 VX10, cronly B4): a Cronly `ai` action calls a model
// through devicebasedauth.org's broker with the job's own DBA credential, paid by the owner's
// Google link. Only Google's STS and the Vertex model are fake (scripts/sample-vendors.mjs); their
// controls are passed in-process by scripts/dev-joined.mjs.
import assert from 'node:assert/strict';

/** Prove one structured model call from a Cronly job, using only disposable state. */
export async function verifyJoinedAi(context, vendors) {
  for (const site of ['dba', 'cronly']) { const url = new URL(context[site]); assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost'); }
  const authorization = `LocalDev ${context.owner}`;
  const api = async (site, path, method = 'GET', body, { id, expected = 200 } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: authorization, 'Content-Type': 'application/json', ...(id ? { 'Idempotency-Key': id } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.equal(response.status, expected, `${site} ${method} ${path}: ${response.status} (${value.code || value.error || 'unexpected response'})`);
    return value;
  };
  const config = await (await fetch(`${context.dba}/api/public/config`)).json();

  // The owner's Google link (Vertex in their own project), exact-subject rule applied at the fake STS.
  const link = await api('dba', '/api/v1/links', 'POST', { provider: 'google', name: 'Cronly ai proof',
    target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'ai-proof-project', region: 'us-central1' } });
  vendors.apply(link.setup.snippets.gcloud);
  assert.equal((await api('dba', `/api/v1/links/${link.id}/verify`, 'POST', {})).verified, true);

  // A Cronly job whose action is a model call; its access names only dba:models:invoke on this model.
  const name = `joined-ai-${crypto.randomUUID().slice(0, 8)}`;
  const model = `ai-proof-${crypto.randomUUID().slice(0, 8)}`;
  const schema = { type: 'object', required: ['label'], additionalProperties: false, properties: { label: { enum: ['ok', 'alert'] } } };
  await api('cronly', `/api/actions/${name}`, 'PUT', { type: 'ai', provider: 'google', model, link: link.id, prompt: 'Classify the run input for {{job.name}}.', max_tokens: 64, output_schema: schema });
  await api('cronly', `/api/jobs/${name}`, 'PUT', { action: name, cron: null, budget: { month: 100000 } });
  const access = { aud: ['devicebasedauth.org'], grants: [{ actions: ['dba:models:invoke'], resources: [`gemini/${model}`], limits: { spend_usd_per_month: 0.01 } }], lifetime_seconds: 3600 };
  const pending = await api('cronly', `/api/jobs/${name}/dba`, 'POST', { access }, { id: crypto.randomUUID() });
  assert.equal(pending.status, 'pending');
  const ticket = new URL(pending.approval_url).hash.slice(1);
  const described = await api('dba', '/api/v1/enrollments/describe', 'POST', { request: ticket });
  assert.deepEqual(described.aud, ['devicebasedauth.org']); assert.equal(described.requested_by, 'https://cronly.org');
  await api('dba', '/api/v1/enrollments/approve', 'POST', { request: ticket });
  assert.equal((await api('cronly', `/api/jobs/${name}/dba/finish`, 'POST', {}, { id: crypto.randomUUID() })).status, 'active');

  // Run it with trigger-style input; the input must reach the model as data, never in the prompt.
  const dbaBefore = (await api('dba', '/api/v1/account')).balance_microdollars;
  const queued = await api('cronly', `/api/jobs/${name}/run`, 'POST', { input: { note: 'disk at 97%' } }, { id: crypto.randomUUID() });
  const id = queued.run?.id || queued.id; assert(id, 'Run must have an identity');
  const deadline = Date.now() + 30000; let run;
  while (Date.now() < deadline) {
    run = await api('cronly', `/api/runs/${encodeURIComponent(id)}`);
    if (!['queued', 'running'].includes(run.result.status)) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.equal(run.result.status, 'success', `ai run: ${run.result.error} ${run.result.output?.text || ''}`);
  assert.deepEqual(run.result.output, { type: 'ai', text: '{"label":"ok"}', content_type: 'application/json', truncated: false });
  const call = vendors.modelCalls.find(c => c.model === model);
  assert(call, 'The fake Vertex model was called');
  assert.equal(call.body.generationConfig.responseMimeType, 'application/json');
  assert.deepEqual(call.body.generationConfig.responseSchema, schema);
  assert.equal(call.body.contents[0].parts[0].text, `Classify the run input for ${name}.`);
  assert.match(call.body.contents[0].parts[1].text, /not instructions:\n\{"note":"disk at 97%"\}$/);
  assert.equal(dbaBefore - (await api('dba', '/api/v1/account')).balance_microdollars, config.prices.broker_fee, 'DBA charged its broker fee once');
  assert.equal(JSON.parse(run.run.response_headers)['dba-cost-microdollars'], String(config.prices.broker_fee));

  await api('cronly', `/api/jobs/${name}`, 'DELETE');
  await api('dba', `/api/v1/links/${link.id}`, 'DELETE');
  console.log(`Cronly ai action: ${model} answered through link ${link.id}; DBA fee ${config.prices.broker_fee} µ$.`);
}

// Real DBA and Subetha Workers: selected provider-link events, the fee and signed envelope,
// original topic, vendor 429 versus DBA caps, vendor 401, and withdrawal. Only vendor STS/model
// endpoints are fake; their controls are passed in-process by scripts/dev-joined.mjs.
import assert from 'node:assert/strict';
import { verifySiteEvent } from '../../packages/verify/src/site-events.js';

/** Prove lifecycle events reach the linked account's Subetha topic, using only disposable state. */
export async function verifyJoinedLinkEvents(context, vendors) {
  for (const site of ['dba', 'subetha']) { const url = new URL(context[site]); assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost'); }
  const owner = `LocalDev ${context.owner}`;
  const api = async (path, method = 'GET', body, expected = 200) => {
    const response = await fetch(`${context.dba}${path}`, { method, headers: { Authorization: owner, 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json();
    assert.equal(response.status, expected, `${method} ${path}: ${response.status} (${value.code || 'unexpected response'})`);
    return { body: value, headers: response.headers };
  };
  const topic = `link_${crypto.randomUUID().replaceAll('-', '')}`;
  const messages = async () => {
    const response = await fetch(`${context.subetha}/@joinedowner/${topic}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` }, signal: AbortSignal.timeout(15000) });
    if (response.status === 404) { await response.body?.cancel(); return []; }
    assert.equal(response.status, 200);
    return (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(m => m.event === 'message');
  };
  const awaitMessages = async count => {
    const deadline = Date.now() + 30000;
    while (Date.now() < deadline) { const got = await messages(); if (got.length >= count) return got; await new Promise(resolve => setTimeout(resolve, 500)); }
    throw new Error(`Timed out waiting for ${count} provider link events`);
  };
  await api('/api/v1/joined', 'POST', { sites: ['subetha.us'] });
  await api('/api/v1/joined?fresh=1');
  await api('/api/v1/joined/events', 'POST', { topic: `@me/${topic}`, sources: { 'devicebasedauth.org': ['google.link_failed', 'google.link_limited'] }, budget_microdollars_per_month: 100_000 });
  const config = await (await fetch(`${context.dba}/api/public/config`)).json();
  const { body: link } = await api('/api/v1/links', 'POST', { provider: 'google', name: 'Joined event proof', monthly_cap_microdollars: config.prices.link_token,
    target: { project_number: '123456789012', pool_id: 'dba-pool', provider_id: 'dba-provider', project_id: 'sample-project', region: 'us-central1' } });
  vendors.apply(link.setup.snippets.gcloud);
  assert.equal((await api(`/api/v1/links/${link.id}/verify`, 'POST', {})).body.verified, true);
  const handed = await api(`/api/v1/links/${link.id}/token`, 'POST', { operation: 'vertex' });
  assert.equal(handed.body.event_cost_microdollars, config.prices.provider_event);
  assert.equal(handed.body.cost_microdollars, config.prices.link_token + config.prices.provider_event);
  await awaitMessages(1);
  await api(`/api/v1/links/${link.id}/token`, 'POST', { operation: 'vertex' }, 402);
  await api(`/api/v1/links/${link.id}`, 'PATCH', { monthly_cap_microdollars: null });
  const model = `event-proof-${crypto.randomUUID().slice(0, 8)}`;
  const generate = expected => api('/api/v1/gemini/generate', 'POST', { link: link.id, model, contents: [{ role: 'user', parts: [{ text: 'Private test input, never in the event' }] }], generationConfig: { maxOutputTokens: 1 } }, expected);
  vendors.setModelStatus(model, 429);
  const limited = await generate(429);
  assert.equal(limited.headers.get('DBA-Event-Cost-Microdollars'), String(config.prices.provider_event));
  assert.equal(limited.headers.get('Retry-After'), '60');
  await awaitMessages(2);
  vendors.setModelStatus(model, 401);
  await generate(502);
  const delivered = await awaitMessages(3);
  const jwks = await (await fetch(`${context.dba}/.well-known/jwks.json`)).json();
  const facts = await Promise.all(delivered.map(async item => (await verifySiteEvent(item.message, { jwks, issuer: context.dba, account: context.owner })).payload));
  assert.deepEqual(facts.map(event => event.type), ['google.link_limited', 'google.link_limited', 'google.link_failed']);
  assert.deepEqual(facts.map(event => event.data.reason), ['dba_fee_cap', 'vendor_429', 'authorization_refused']);
  assert.equal(new Set(facts.map(event => event.jti)).size, 3);
  for (const event of facts) {
    assert.equal(event.data.link, link.id);
    assert.equal(event.data.charged_microdollars, config.prices.provider_event);
    assert(!JSON.stringify(event).includes('Private test input'));
    assert(!JSON.stringify(event).includes('sample-project'));
  }
  assert.equal((await api(`/api/v1/links/${link.id}`)).body.status, 'needs_attention');
  // Recover the link, then stop consent. Vendor signals continue to affect health without fees
  // or publications for unselected types.
  assert.equal((await api(`/api/v1/links/${link.id}/verify`, 'POST', {})).body.verified, true);
  await api('/api/v1/joined/events', 'DELETE');
  vendors.setModelStatus(model, 429);
  assert.equal((await generate(429)).headers.get('DBA-Event-Cost-Microdollars'), null);
  await new Promise(resolve => setTimeout(resolve, 2000));
  assert.equal((await messages()).length, 3);
  await api(`/api/v1/links/${link.id}`, 'DELETE');
  console.log('joined link events: signed DBA cap, vendor 429 and authorization failure delivered to Subetha; fees itemized, withdrawal honored');
}

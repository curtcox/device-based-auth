// Local end-to-end composite app consent. Sibling balances and spend are fictional fixtures.
import assert from 'node:assert/strict';
import { generateKeyPair, exportPublicJwk, signJws, inspectCredential } from '@devicebasedauth/verify';
const origin = process.env.DBA_ORIGIN || 'http://localhost:8787';
const owner = `app-sample-${crypto.randomUUID()}`;
const config = await (await fetch(`${origin}/api/public/config`)).json();
assert.equal(config.local, true, 'Run this sample only against dev:local');
async function api(path, body, authenticated = true) {
  const response = await fetch(`${origin}${path}`, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...(authenticated ? { Authorization: `LocalDev ${owner}` } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const data = await response.json(); assert.equal(response.status, 200, JSON.stringify(data)); return data;
}
await api('/api/v1/dev/deposit', { amount_microdollars: 1000000 });
await api('/api/v1/joined', { sites: ['hashbin.org', 'subetha.us'] });
const manifest = { dba_app: 1, name: 'Doorbell sample', origins: ['https://doorbell.example'], purpose: 'Store each ring and notify its owner.', grants: [
  { aud: 'hashbin.org', actions: ['hashbin:content:write'], budget_usd_per_month: 1 },
  { aud: 'subetha.us', actions: ['subetha:publish'], resources: ['@me/doorbell_*'], budget_usd_per_month: 1 }
], budget_usd_per_month: 1 };
const key = await generateKeyPair(false);
const jwk = await exportPublicJwk(key.publicKey);
const request = await signJws({ typ: 'dba-enroll+jwt', jwk }, { iat: Math.floor(Date.now() / 1000), manifest, requested_by: manifest.origins[0], device: { name: 'Doorbell sample', kind: 'server' } }, key.privateKey);
const started = await api('/api/v1/enrollments', { request }, false);
const description = await api('/api/v1/enrollments/describe', { request: started.request }, false);
assert.equal(description.price_microdollars, config.prices.issue + config.prices.app_budget_check);
// In production the owner opens started.approval_url and approves after signing in.
const issued = await api('/api/v1/enrollments/approve', { request: started.request, budget_usd_per_month: 0.5, app_budget_interval_seconds: 86400 });
const payload = inspectCredential(issued.credential).payload;
assert.deepEqual(payload.aud, ['hashbin.org', 'subetha.us']);
assert.equal(payload.app.budget_usd_per_month, 0.5);
assert.equal((await api(`/api/v1/credentials/${issued.cid}/budget`)).state, 'active');
assert.equal((await api('/api/v1/revoke-app', { name: manifest.name, origin: manifest.origins[0] })).count, 1);
console.log('ok composite app consent, budget checks and grouped revocation');

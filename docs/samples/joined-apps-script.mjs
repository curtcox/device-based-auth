// Execute the real Apps Script library + example against real DBA and Subetha Workers. Only
// Google's ID token and Apps Script services are faked. UrlFetchApp is synchronous: run its shim
// in a child so curl cannot block the parent's fake-Google server or joined-stack event loop.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { appsScriptHarness, appsScriptResponse } from '../../test-utils/fakes/apps-script.js';

/** Run the library and sample with a disposable policy; called by npm run test:joined (CI). */
export async function verifyJoinedAppsScript(context) {
  const result = await promisify(execFile)(process.execPath, [fileURLToPath(import.meta.url)], {
    env: { ...process.env, DBA_JOINED_APPS_SCRIPT: JSON.stringify(context) }, timeout: 120000
  });
  assert(result.stdout.includes('ok Apps Script: two Subetha publishes, one workload exchange, narrow grant and revocation enforced'));
  process.stdout.write(result.stdout);
}

async function run(context) {
  for (const site of ['dba', 'subetha', 'vendors']) {
    const url = new URL(context[site]);
    assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, 'localhost');
  }
  const api = async (site, path, method = 'GET', body) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: {
      Authorization: site === 'dba' ? `LocalDev ${context.owner}` : `Bearer ${context.subetha_token}`, 'Content-Type': 'application/json'
    }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    assert(response.ok, `${site} ${method} ${path} answered HTTP ${response.status}`);
    return response.json();
  };
  const google = await (await fetch(`${context.vendors}/_sample/apps-script-token`)).json();
  const topic = `@joinedowner/script_${crypto.randomUUID().replaceAll('-', '')}`;
  await api('subetha', `/${topic}`, 'POST', { topic, message: 'Owner created this topic' });
  const policy = await api('dba', '/api/v1/workload/trust-policies', 'POST', {
    kind: 'google', name: 'Joined Apps Script example', match: { apps_script_client_id: google.client_id, subject: google.subject },
    aud: ['subetha.us'], grants: [{ actions: ['subetha:publish'], resources: [topic] }], bearer_allowed: true
  });
  const before = (await api('dba', '/api/v1/account')).balance_microdollars;
  const quote = await api('dba', '/api/public/config');
  const curlQuote = value => `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r/g, '\\r').replace(/\n/g, '\\n')}"`;
  const runtime = appsScriptHarness({ identity: google.token, fetcher: (url, options) => {
    const target = new URL(url);
    assert(['devicebasedauth.org', 'subetha.us'].includes(target.hostname));
    const local = `${target.hostname === 'subetha.us' ? context.subetha : context.dba}${target.pathname}${target.search}`;
    // Pass bodies and headers on stdin, including bearer tokens; none appear in argv or logs.
    const config = [`url = ${curlQuote(local)}`, `request = ${curlQuote((options.method || 'get').toUpperCase())}`];
    if (options.contentType) config.push(`header = ${curlQuote(`Content-Type: ${options.contentType}`)}`);
    for (const [key, value] of Object.entries(options.headers || {})) config.push(`header = ${curlQuote(`${key}: ${value}`)}`);
    if (options.payload !== undefined) config.push(`data = ${curlQuote(options.payload)}`);
    const raw = execFileSync('curl', ['--silent', '--show-error', '--max-time', '15', '--config', '-', '--write-out', '\n%{http_code}'], { input: config.join('\n'), encoding: 'utf8' });
    const split = raw.lastIndexOf('\n'); const status = Number(raw.slice(split + 1));
    if (status >= 400 && !options.muteHttpExceptions) throw new Error(`Site answered HTTP ${status}`);
    return appsScriptResponse(status, raw.slice(0, split));
  } });
  try {
    runtime.notify(policy.id, topic, 'First Apps Script notification');
    runtime.notify(policy.id, topic, 'Second Apps Script notification');
    const tokenCalls = runtime.calls.filter(c => c.url.endsWith('/api/v1/workload/token'));
    assert.equal(tokenCalls.length, 1, 'The repeated Google token was exchanged twice');
    const exchange = JSON.parse(tokenCalls[0].options.payload);
    assert.equal(exchange.subject_token, google.token);
    assert.equal(exchange.audience, 'subetha.us');
    assert.equal(before - (await api('dba', '/api/v1/account')).balance_microdollars, quote.prices.workload_exchange);
    const response = await fetch(`${context.subetha}/${topic}/json?poll=1`, { headers: { Authorization: `Bearer ${context.subetha_token}` } });
    assert.equal(response.status, 200);
    const messages = (await response.text()).split('\n').filter(Boolean).map(line => JSON.parse(line)).filter(m => m.event === 'message');
    assert(messages.some(m => m.message === 'First Apps Script notification'));
    assert(messages.some(m => m.message === 'Second Apps Script notification'));
    const denied = runtime.fetch('https://subetha.us/@joinedowner/elsewhere', { dba: { policy: policy.id }, method: 'post', muteHttpExceptions: true, payload: 'outside the policy' });
    assert.equal(denied.getResponseCode(), 403);
    await api('dba', `/api/v1/workload/trust-policies/${policy.id}`, 'DELETE');
    // The real verifier may still hold its 60 s status-list cache. Poll an ungranted read
    // until authentication sees revocation, without repeating any paid publish during the wait.
    const deadline = Date.now() + 75000;
    let checked;
    do {
      checked = runtime.fetch(`https://subetha.us/${topic}/json?poll=1`, { dba: { policy: policy.id }, muteHttpExceptions: true });
      if (checked.getResponseCode() === 401) break;
      assert.equal(checked.getResponseCode(), 403);
      await new Promise(resolve => setTimeout(resolve, 1000));
    } while (Date.now() < deadline);
    assert.equal(checked.getResponseCode(), 401);
    const revoked = runtime.fetch(`https://subetha.us/${topic}`, { dba: { policy: policy.id }, method: 'post', muteHttpExceptions: true, payload: 'revoked' });
    assert.equal(revoked.getResponseCode(), 401);
    const refusal = JSON.parse(revoked.getContentText());
    assert.equal(refusal.dba_code ?? refusal.code, 'revoked');
    console.log('ok Apps Script: two Subetha publishes, one workload exchange, narrow grant and revocation enforced');
  } finally {
    const policies = await api('dba', '/api/v1/workload/trust-policies');
    if (policies.items.some(p => p.id === policy.id)) await api('dba', `/api/v1/workload/trust-policies/${policy.id}`, 'DELETE');
  }
}

if (process.env.DBA_JOINED_APPS_SCRIPT) await run(JSON.parse(process.env.DBA_JOINED_APPS_SCRIPT));

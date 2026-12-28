// The wave-0 proof on the real four-site stack (task B17, todo/vendor_integrations.md §5):
//   1. A GitHub Actions job with no stored secret gets a workload credential (VX5), publishes to
//      Hashbin, schedules a Cronly check and notifies through Subetha into a Teams Workflows URL
//      and a Google Chat webhook (VX11 `webhook` mode). It also gets a provenance statement for
//      its report from devicebasedauth.org (VX12, `asserted_by: workload`) and attaches it on
//      Hashbin, whose public provenance read then names the run.
//   2. Every known fake MCP client (VX14) connects through devicebasedauth.org: one consent
//      covers the three sites' MCP servers, one gateway consent reaches all of them at once, and
//      DBA's own MCP server takes one more.
// GitHub, the chat services and the clients' metadata documents are the fakes in
// scripts/sample-vendors.mjs; everything else is the real local Workers.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { KNOWN_CLIENTS } from '../../src/auth/known-clients.js';
import { createFakeMcpClient } from '../../test-utils/fakes/mcp-client.js';
import { SAMPLE_REPOSITORY } from '../../scripts/sample-vendors.mjs';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PROFILES = KNOWN_CLIENTS;
const fakeClient = (profile, options = {}) => createFakeMcpClient({ profile, origin: 'http://unused', fetch, approve: async () => ({}), ...options });
// The production names each site's MCP server answers to (DBA's connector resources).
const SITES = { hashbin: 'hashbin.org', cronly: 'cronly.org', subetha: 'subetha.us' };
const resourceOf = site => `https://${SITES[site]}/mcp`;
// Write-only chat webhook URLs as the chat tools hand them out; the query is the secret.
const TEAMS_URL = 'https://prod-01.westus.logic.azure.com/workflows/0123456789abcdef0123456789abcdef/triggers/manual/paths/invoke?api-version=2016-06-01&sig=JOINEDSIG';
const GCHAT_URL = 'https://chat.googleapis.com/v1/spaces/AAAAjoined/messages?key=JOINEDKEY&token=JOINEDTOKEN';

/** Run the proof against a running `scripts/dev-joined.mjs` stack. */
export async function verifyJoinedVendors(context) {
  for (const site of ['dba', 'hashbin', 'cronly', 'subetha', 'vendors']) assert.equal(new URL(context[site]).hostname, 'localhost');
  const owner = `LocalDev ${context.owner}`; const subethaOwner = `Bearer ${context.subetha_token}`;
  const call = async (site, path, { method = 'GET', body, auth = owner, headers = {}, expected = 200, text = false } = {}) => {
    const response = await fetch(`${context[site]}${path}`, { method, headers: { Authorization: auth, ...(body === undefined || text ? {} : { 'Content-Type': 'application/json' }), ...headers },
      ...(body === undefined ? {} : { body: text ? body : JSON.stringify(body) }), signal: AbortSignal.timeout(15000) });
    const value = await response.json().catch(() => ({}));
    assert.equal(response.status, expected, `${site} ${method} ${path}: ${response.status} (${value.code || value.error || JSON.stringify(value).slice(0, 200)})`);
    return value;
  };

  // 1a. The owner, once: a Subetha topic delivering to Teams and Google Chat, and a trust policy
  // for one repository's main branch, by GitHub's numeric ids.
  const topic = `@joinedowner/ci_${crypto.randomUUID().replaceAll('-', '')}`;
  await call('subetha', `/${topic}`, { method: 'POST', auth: subethaOwner, body: { topic, message: 'Topic created by the owner' } });
  const chats = [];
  for (const [format, address] of [['teams', TEAMS_URL], ['google_chat', GCHAT_URL]]) {
    const endpoint = await call('subetha', '/v1/endpoints', { method: 'POST', auth: subethaOwner, body: { kind: 'webhook', format, address }, expected: 201 });
    assert(!JSON.stringify(endpoint).includes('JOINED'), 'Subetha showed a chat webhook secret');
    const subscription = await call('subetha', '/v1/subscriptions', { method: 'POST', auth: subethaOwner, body: { topic, endpoint_id: endpoint.id }, expected: 201 });
    chats.push({ endpoint, subscription });
  }
  const policy = await call('dba', '/api/v1/workload/trust-policies', { method: 'POST', body: {
    kind: 'github', name: 'joined wave-0 proof',
    match: { repository_id: SAMPLE_REPOSITORY.id, repository_owner_id: SAMPLE_REPOSITORY.owner_id, ref: [SAMPLE_REPOSITORY.ref] },
    aud: Object.values(SITES), token_lifetime_s: 900,
    grants: [{ actions: ['hashbin:content:write'] }, { actions: ['cronly:change', 'cronly:read'] }, { actions: ['subetha:publish'], resources: [topic] }]
  } });

  // 1b. The job (what setup-dba runs): GitHub's OIDC token for a key made in the job.
  const home = mkdtempSync(join(tmpdir(), 'dba-joined-vendors-'));
  const name = `ci-check-${crypto.randomUUID().slice(0, 8)}`;
  try {
    // Asynchronous: the launcher's own event loop serves the fake GitHub runner endpoint.
    const dba = async (...args) => (await promisify(execFile)(process.execPath, [join(ROOT, 'packages/cli/dba.js'), ...args], { env: { ...process.env, ...context.runner_env, DBA_ORIGIN: context.dba, DBA_HOME: home, DBA_AUTO_RENEW: '0' }, encoding: 'utf8' })).stdout;
    await dba('workload', 'token', '--policy', policy.id);
    const status = JSON.parse(await dba('status', '--json'));
    assert.equal(status.credential.wl?.github?.repository_id, SAMPLE_REPOSITORY.id);
    // Each request gets its own DPoP proof from `dba headers`; the key never leaves the job.
    const signed = async (method, site, path) => Object.fromEntries((await dba('headers', method, `${context[site]}${path}`)).trim().split('\n').map(line => [line.slice(0, line.indexOf(':')), line.slice(line.indexOf(':') + 2)]));
    const job = async (site, path, options = {}) => { const { Authorization, ...rest } = await signed(options.method || 'GET', site, path); return call(site, path, { ...options, auth: Authorization, headers: { ...rest, ...options.headers } }); };

    const build = crypto.randomUUID();
    // Over 64 bytes, so Hashbin stores it (shorter content is inline in its id).
    const report = `Build ${build} of ${SAMPLE_REPOSITORY.name} passed all checks`;
    const published = await job('hashbin', '/api/content', { method: 'POST', body: report, text: true, headers: { 'Content-Type': 'text/plain' }, expected: 201 });
    assert(published.cid, 'Hashbin returned no content id');
    // VX12: DBA signs where the report came from, from the credential's verified wl.github claim
    // (the job names no source), and Hashbin checks it against the stored bytes and the owner.
    const sha256 = createHash('sha256').update(report).digest('hex');
    const made = await job('dba', '/api/v1/provenance', { method: 'POST', body: { site: SITES.hashbin, content: { sha256, size: Buffer.byteLength(report), media_type: 'text/plain' } } });
    assert.deepEqual([made.payload.source.kind, made.payload.source.asserted_by, made.payload.source.repository_id], ['github.actions', 'workload', SAMPLE_REPOSITORY.id]);
    const attached = await job('hashbin', `/api/content/${published.cid}/provenance`, { method: 'POST', body: { statement: made.statement }, expected: 201 });
    // Hashbin's generated provenance price in µ$ (GET /v1/prices); older pins charged 1¢. Its
    // cost_cents is rounded up to a whole cent once it also answers cost_microdollars.
    const prices = await fetch(`${context.hashbin}/v1/prices`).then(r => r.ok ? r.json() : null, () => null);
    assert.equal(attached.cost_microdollars ?? Math.round(attached.cost_cents * 10_000), prices?.skus?.provenance?.price_microdollars ?? 10_000);
    await job('hashbin', `/api/content/${published.cid}/provenance`, { method: 'POST', body: { statement: made.statement.replace(/\.([A-Za-z0-9_-])([^.]*)$/, (_, c, rest) => `.${c === 'A' ? 'B' : 'A'}${rest}`) }, expected: 400 });
    const shown = await (await fetch(`${context.hashbin}/api/content/${published.cid}/provenance`)).json();
    assert.equal(shown.statements.length, 1, 'Hashbin does not show the statement');
    assert.deepEqual([shown.statements[0].kind, shown.statements[0].source_verified, shown.statements[0].source.run_id, shown.statements[0].publisher], ['github.actions', true, made.payload.source.run_id, made.payload.sub]);
    await job('cronly', `/api/actions/${name}`, { method: 'PUT', body: { type: 'http', url: `https://hashbin.org/${published.cid}`, method: 'GET' } });
    await job('cronly', `/api/jobs/${name}`, { method: 'PUT', body: { action: name, cron: '0 * * * *', budget: { month: 100000 } } });
    const jobs = await job('cronly', '/api/jobs');
    assert((jobs.items || jobs.jobs || []).some(item => item.name === name), 'Cronly does not list the scheduled check');
    await job('subetha', `/${topic}`, { method: 'POST', body: { topic, title: 'CI', message: `${report}: https://hashbin.org/${published.cid}` } });
    // A second topic is outside the policy's resources.
    await job('subetha', '/@joinedowner/elsewhere', { method: 'POST', body: { topic: '@joinedowner/elsewhere', message: 'refused' }, expected: 403 });

    const deadline = Date.now() + 30000; let seen = [];
    while (Date.now() < deadline) {
      // Matched on the build id: Subetha escapes markdown characters (a cid's `_`) in chat text.
      seen = (await (await fetch(`${context.vendors}/_sample/chat`)).json()).items.filter(item => JSON.stringify(item.body).includes(build));
      if (seen.length >= 2) break;
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const teams = seen.find(item => item.host.endsWith('.logic.azure.com')); const gchat = seen.find(item => item.host === 'chat.googleapis.com');
    assert(teams && gchat, `Chat deliveries missing: ${JSON.stringify(seen)}`);
    assert.equal(teams.query, new URL(TEAMS_URL).search); assert.equal(gchat.query, new URL(GCHAT_URL).search);
    assert.equal(teams.body.attachments[0].contentType, 'application/vnd.microsoft.card.adaptive');
    assert(gchat.body.text.includes(build), 'Google Chat text lacks the report');
    console.log(`ok keyless CI job for ${SAMPLE_REPOSITORY.name}: Hashbin ${published.cid} with workload provenance, Cronly check ${name} hourly, Teams and Google Chat notified`);
  } finally {
    rmSync(home, { recursive: true, force: true });
    // Absent when the job failed before creating them.
    await call('cronly', `/api/jobs/${name}`, { method: 'DELETE' }).catch(() => {});
    await call('cronly', `/api/actions/${name}`, { method: 'DELETE' }).catch(() => {});
    for (const { endpoint, subscription } of chats) {
      await call('subetha', `/v1/subscriptions/${subscription.id}`, { method: 'DELETE', auth: subethaOwner });
      await call('subetha', `/v1/endpoints/${endpoint.id}`, { method: 'DELETE', auth: subethaOwner });
    }
    await call('dba', `/api/v1/workload/trust-policies/${policy.id}`, { method: 'DELETE' });
  }

  await checkHashbinTools(context, call);

  // 2. Every known profile. The owner's click on the consent page is a POST as the owner.
  const approve = async body => call('dba', '/oauth/authorize', { method: 'POST', body });
  const mcp = async (url, token, method, params = {}) => {
    const response = await fetch(url, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), signal: AbortSignal.timeout(15000) });
    const raw = await response.text();
    assert.equal(response.status, 200, `${url} ${method}: ${response.status} ${raw.slice(0, 200)}`);
    const message = JSON.parse(raw.startsWith('{') ? raw : raw.split('\n').find(line => line.startsWith('data:')).slice(5));
    assert(!message.error, `${url} ${method}: ${JSON.stringify(message.error)}`);
    return message.result;
  };
  const unauthorized = await fetch(`${context.vendors}/_sample/client-assertion`, { method: 'POST' });
  assert.equal(unauthorized.status, 401, 'Fake client signer needs the disposable harness secret');
  await unauthorized.body?.cancel();
  for (const profile of PROFILES) {
    const assertion = profile.id === 'chatgpt' ? {
      jwksUri: new URL('/oauth/jwks.json', profile.cimd).href,
      async sign(audience) {
        assert.equal(audience, `${context.dba}/oauth/token`);
        const signed = await fetch(`${context.vendors}/_sample/client-assertion`, { method: 'POST', headers: { Authorization: `Bearer ${context.runner_env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` }, signal: AbortSignal.timeout(5000) });
        assert.equal(signed.status, 200, 'Fake ChatGPT signing failed');
        return (await signed.json()).assertion;
      }
    } : undefined;
    const client = fakeClient(profile, { origin: context.dba, approve, assertion });
    // One consent screen for Hashbin with Cronly and Subetha ticked; the others need no screen.
    await client.connect(resourceOf('hashbin'), { also: [SITES.cronly, SITES.subetha] });
    for (const site of ['cronly', 'subetha']) assert((await client.connect(resourceOf(site), { silent: true })).access_token, `${profile.name}: ${site} asked for consent again`);
    for (const site of Object.keys(SITES)) {
      const { tools } = await mcp(`${context[site]}/mcp`, client.tokens.get(resourceOf(site)).access_token, 'tools/list');
      assert(tools.length > 0, `${profile.name}: ${site} listed no tools`);
    }
    // A Hashbin token is refused at Cronly.
    const wrong = await fetch(`${context.cronly}/mcp`, { method: 'POST', headers: { Authorization: `Bearer ${client.tokens.get(resourceOf('hashbin')).access_token}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    assert.equal(wrong.status, 401, `${profile.name}: Cronly accepted a Hashbin token`); await wrong.body?.cancel();
    // The gateway: one consent, one URL, every site's tools, each call reaching the real site.
    const gateway = await client.connect(`${context.dba}/mcp/all`);
    const { tools } = await mcp(`${context.dba}/mcp/all`, gateway.access_token, 'tools/list');
    // Each site's default read (the CI job's notice is on the Subetha topic).
    for (const [tool, args] of [['hashbin_balance', {}], ['cronly_list_jobs', {}], ['subetha_poll', { topic }]]) {
      assert(tools.some(t => t.name === tool), `${profile.name}: gateway lacks ${tool}`);
      const result = await mcp(`${context.dba}/mcp/all`, gateway.access_token, 'tools/call', { name: tool, arguments: args });
      assert(!result.isError, `${profile.name}: ${tool} failed: ${JSON.stringify(result.content).slice(0, 300)}`);
      if (tool === 'subetha_poll') assert(JSON.stringify(result.content).includes('of sample-org/site passed'), `${profile.name}: the CI notice is not on the topic`);
    }
    // devicebasedauth.org's own MCP server (account, credentials, gates) is its own consent.
    const own = await client.connect(`${context.dba}/mcp`);
    assert((await mcp(`${context.dba}/mcp`, own.access_token, 'tools/list')).tools.length > 0, `${profile.name}: DBA listed no tools`);
    // Every resource refreshes against the real issuer, and its replacement token reaches MCP.
    const original = client.tokens.get(resourceOf('hashbin')).refresh_token;
    if (assertion) {
      const copied = await client.replay(original, resourceOf('hashbin'), { authenticate: false });
      assert.equal(copied.body.error, 'invalid_grant', 'ChatGPT refresh worked without its key');
    }
    for (const [resource, url] of [...Object.keys(SITES).map(site => [resourceOf(site), `${context[site]}/mcp`]), ...['/mcp/all', '/mcp'].map(path => [`${context.dba}${path}`, `${context.dba}${path}`])]) {
      assert.equal((await client.refresh(resource)).status, 200, `${profile.name}: refresh failed`);
      assert((await mcp(url, client.tokens.get(resource).access_token, 'tools/list')).tools.length > 0, `${profile.name}: refreshed token failed at ${url}`);
    }
    // A retry (or a racing copy) of that refresh inside the grace window gets the token the client holds.
    const retried = await client.replay(original, resourceOf('hashbin'));
    assert.equal(retried.status, 200, `${profile.name}: a retried refresh inside the grace window was refused`);
    assert.equal(retried.body.refresh_token, client.tokens.get(resourceOf('hashbin')).refresh_token, `${profile.name}: a retried refresh got another token`);
    // Once that successor has rotated in turn, the first token is a leaked copy.
    assert.equal((await client.refresh(resourceOf('hashbin'))).status, 200, `${profile.name}: second refresh failed`);
    const replayed = await client.replay(original, resourceOf('hashbin'));
    if (profile.refresh === 'stable') assert.equal(replayed.status, 200, 'Stable refresh stopped working');
    else {
      assert.equal(replayed.body.error, 'invalid_grant', 'Rotated refresh replay was accepted');
      assert.equal((await client.refresh(resourceOf('cronly'))).body.error, 'invalid_grant', 'Replay did not end the shared connector');
      assert.equal((await client.refresh(`${context.dba}/mcp/all`)).body.error, 'invalid_grant', 'Replay did not end gateway access');
    }
    console.log(`ok ${profile.name} (fake, ${profile.refresh} refresh${assertion ? ', signed assertions' : ''}): all four MCP servers, gateway calls, refresh and replay checks`);
  }
}

/** An agent registers apps only on the websites its owner named; asking again gives the same app. */
async function checkRegisterApp({ ask, use, own, github }) {
  const app = { app_name: 'Gateway check', redirect_uris: [`${own}/`] };
  const { client_id } = await use('hashbin_register_app', app);
  assert.match(client_id, /^app_/);
  assert.equal((await use('hashbin_register_app', app)).client_id, client_id, 'A retry made a second app');
  assert(JSON.stringify(await use('hashbin_list_apps')).includes(client_id), 'The new app is not listed');
  await use('hashbin_register_app', { app_name: 'Gateway check, shared', redirect_uris: [`${github}/check/`] });
  const elsewhere = await ask('hashbin_register_app', { app_name: 'Elsewhere', redirect_uris: ['https://elsewhere.example/'] });
  assert(elsewhere.failed && elsewhere.data.error === 'app_origin_not_allowed', `register_app elsewhere: ${JSON.stringify(elsewhere.data)}`);
}

/**
 * Hashbin's account tools through the gateway, with an agent key that holds only their actions:
 * each reaches the real site, and what costs money is quoted before it is bought.
 */
async function checkHashbinTools(context, call) {
  const actions = ['content:write', 'content:extend', 'ratelimit:purchase', 'aliases:read', 'aliases:write', 'transactions:read', 'availability:read', 'suppliers:read', 'apps:read', 'apps:register'].map(scope => `hashbin:${scope}`);
  // The websites its apps may use: one of the owner's own, and a github.io one the owner accepts as shared.
  const own = `https://app-${crypto.randomUUID().slice(0, 8)}.example`; const github = 'https://sample-org.github.io';
  const agent = await call('dba', '/api/v1/agent-keys', { method: 'POST', body: { name: 'Hashbin tools', actions, app_websites: [own, github], app_websites_shared: true } });
  const ask = async (name, args = {}) => {
    const { result, error } = await call('dba', '/mcp/all', { method: 'POST', auth: `Bearer ${agent.key}`, headers: { Accept: 'application/json, text/event-stream' }, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } });
    assert(!error, `${name}: ${JSON.stringify(error)}`);
    return { failed: result.isError === true, data: result.structuredContent ?? JSON.parse(result.content[0].text) };
  };
  const use = async (name, args) => { const { failed, data } = await ask(name, args); assert(!failed, `${name} failed: ${JSON.stringify(data).slice(0, 300)}`); return data; };
  try {
    // Over 64 bytes: Hashbin sells no downloads of shorter content.
    const { cid } = await use('hashbin_publish', { content: `Gateway check ${crypto.randomUUID()}, long enough to be stored rather than inline` });
    const extend = { cid, months: 1 }; const allowance = { cid, min_time_between_requests_ms: 1000, duration_seconds: 3600 };
    const plan = await use('quote_plan', { steps: [{ tool: 'hashbin_extend_content', arguments: extend }, { tool: 'hashbin_buy_download_allowance', arguments: allowance }] });
    assert.deepEqual(plan.steps.map(step => step.status), ['quoted', 'quoted'], JSON.stringify(plan.steps));
    await use('hashbin_extend_content', extend);
    await use('hashbin_buy_download_allowance', allowance);
    const name = `gateway-${crypto.randomUUID().slice(0, 8)}`;
    // The owner buys the alias at Hashbin; the agent only points it.
    await call('hashbin', '/api/user/aliases/personal', { method: 'POST', body: { name, cid, months: 1 }, expected: 201 });
    await use('hashbin_set_alias', { name, cid });
    assert(JSON.stringify(await use('hashbin_get_alias', { name })).includes(cid), 'The alias does not point at the content');
    for (const tool of ['hashbin_balance_history', 'hashbin_list_availability', 'hashbin_list_suppliers', 'hashbin_list_apps']) await use(tool);
    await checkRegisterApp({ ask, use, own, github });
    // The owner has no global alias: Hashbin itself says so, past every permission check.
    const { failed, data } = await ask('hashbin_set_global_alias', { name, cid });
    assert(failed && !/scope|permission/i.test(JSON.stringify(data)), `set_global_alias: ${JSON.stringify(data)}`);
    console.log("ok Hashbin's account tools through the gateway: quoted, extended, bought an allowance, set and read an alias, registered apps only on the named websites, listed the rest");
  } finally { await call('dba', `/api/v1/credentials/${agent.cid}`, { method: 'DELETE' }); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  assert(process.env.DBA_JOINED_CONTEXT, 'Start scripts/dev-joined.mjs first');
  await verifyJoinedVendors(JSON.parse(await readFile(process.env.DBA_JOINED_CONTEXT, 'utf8')));
}

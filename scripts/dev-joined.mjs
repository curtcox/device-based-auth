// A real four-Worker local stack. All state and credentials are disposable and local.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';
import { createServer } from 'node:net';
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { verifyJoinedStack } from '../docs/samples/joined-stack.mjs';
import { verifyJoinedJobs } from '../docs/samples/joined-jobs.mjs';
import { verifyJoinedEvents } from '../docs/samples/joined-events.mjs';
import { verifyPublishedDomain } from '../docs/samples/domain-proof.mjs';
import { verifyJoinedResilience } from '../docs/samples/joined-resilience.mjs';
import { verifyJoinedVendors } from '../docs/samples/joined-vendors.mjs';
import { verifyJoinedLinkEvents } from '../docs/samples/joined-link-events.mjs';
import { verifyJoinedAppsScript } from '../docs/samples/joined-apps-script.mjs';
import { verifyJoinedSessionWebhooks } from '../docs/samples/joined-agent-webhooks.mjs';
import { verifyJoinedCircle, skipCheck } from '../docs/samples/joined-circle.mjs';
import { verifyJoinedAi, verifyJoinedAgentSession, verifyJoinedTransform, verifyJoinedPublishSteps } from '../docs/samples/joined-ai.mjs';
import { startSampleVendors } from './sample-vendors.mjs';
import { runExamples, needsJoinedStack, exampleRoots } from './examples-harness.mjs';
import { startFakeTally } from './fake-tally-server.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OWNER = 'joined-owner';
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node scripts/dev-joined.mjs [--check] [--strict] [--write-examples] [--port-base N]\nSibling paths: HASHBIN_DIR, CRONLY_DIR, SUBETHA_DIR. Defaults: ../hashbin.org, ../cronly, ../subetha.\nDisposable local state; no production credentials or balances. Ctrl-C stops all four Workers.\n--strict (or DBA_JOINED_STRICT=1, as CI sets): a check the sibling checkouts cannot run fails instead of being skipped.');
  process.exit(0);
}
// A skipped check fails with --strict, so a pinned sibling that lacks a feature cannot pass CI quietly (^joined-strict).
if (args.includes('--strict')) process.env.DBA_JOINED_STRICT = '1';
const option = args.indexOf('--port-base');
const base = Number(option < 0 ? 8787 : args[option + 1]);
if (!Number.isInteger(base) || base < 1024 || base > 65528 || args.some((arg, i) => !['--check', '--strict', '--port-base', '--write-examples'].includes(arg) && !(option >= 0 && i === option + 1))) throw new Error('Use --help for supported options (port base 1024–65528)');
const origin = offset => `http://localhost:${base + offset}`;
const repos = { dba: ROOT, hashbin: resolve(process.env.HASHBIN_DIR || join(ROOT, '../hashbin.org')), cronly: resolve(process.env.CRONLY_DIR || join(ROOT, '../cronly')), subetha: resolve(process.env.SUBETHA_DIR || join(ROOT, '../subetha')) };
const origins = { 'hashbin.org': origin(1), 'cronly.org': origin(2), 'subetha.us': origin(3) };
const children = [];
let state;
let vendors;
const ledgers = [];
let stopping = false;
let stopPromise;
const runtimeEnv = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false', CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false' };
const groupExists = pid => { try { process.kill(-pid, 0); return true; } catch { return false; } };

function stop() {
  if (stopPromise) return stopPromise;
  stopping = true;
  stopPromise = (async () => {
    const active = children.filter(child => child.pid && child.exitCode === null && child.signalCode === null);
    for (const child of active) { try { process.kill(-child.pid, 'SIGTERM'); } catch { /* exited */ } }
    await Promise.all(active.map(async child => {
      const deadline = Date.now() + 3000;
      // A CLI wrapper can exit before its workerd descendants. Watch the whole owned group.
      while (groupExists(child.pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
      if (groupExists(child.pid)) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* exited */ } }
    }));
    if (state) await rm(state, { recursive: true, force: true });
    await vendors?.close();
    for (const ledger of ledgers) ledger.close();
  })();
  return stopPromise;
}
// npm can forward an interrupt already delivered to the foreground group. Repeated signals
// and terminal hangups must await the same cleanup instead of restoring default termination.
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => { void stop().then(() => process.exit(0)); });

async function unusedPort(port) {
  for (const host of ['127.0.0.1', '::1']) {
    const server = createServer();
    try {
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen({ port, host, exclusive: true }, resolve); });
    } catch { throw new Error(`Port ${port} is occupied. Choose --port-base N; existing processes are left running.`); }
    finally { if (server.listening) await new Promise(resolve => server.close(resolve)); }
  }
}

function command(name, cwd, executable, parameters) {
  const child = spawn(executable, parameters, { cwd, env: runtimeEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let output = '';
  const capture = data => { output = (output + data).slice(-32768); };
  child.stdout.on('data', capture); child.stderr.on('data', capture);
  child.on('error', error => { capture(error.message); });
  children.push(child);
  return { child, name, log: () => output };
}
async function run(name, cwd, executable, parameters) {
  const task = command(name, cwd, executable, parameters);
  const code = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} timed out after 90 seconds`)), 90000);
    task.child.once('error', error => { clearTimeout(timer); reject(error); });
    task.child.once('exit', code => { clearTimeout(timer); resolve(code); });
  });
  if (code !== 0) throw new Error(`${name} failed (${code}):\n${task.log()}`);
}
async function ready(task, url) {
  const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (stopping || task.child.exitCode !== null || task.child.signalCode !== null) throw new Error(`${task.name} exited:\n${task.log()}`);
    try { const r = await fetch(url, { signal: AbortSignal.timeout(1000) }); await r.body?.cancel(); if (r.ok) return; } catch { /* starting */ }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`${task.name} did not start:\n${task.log()}`);
}

/** API calls name failures without printing credentials returned by successful calls. */
async function api(origin, authorization, path, body, method = body === undefined ? 'GET' : 'POST') {
  const r = await fetch(`${origin}${path}`, { method, headers: { Authorization: authorization, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000) });
  const result = await r.json();
  if (!r.ok) throw new Error(`${path}: ${r.status} (${String(result.code || result.error || 'request_failed').slice(0, 100)})`);
  return result;
}
async function link(siteOrigin, authorization, prefix) {
  const started = await api(siteOrigin, authorization, `${prefix}/start`, {});
  const url = new URL(started.url);
  if (url.origin !== origin(0)) throw new Error('A local sibling tried to sign in at another issuer');
  const approved = await api(origin(0), `LocalDev ${OWNER}`, '/oauth/authorize', { ...Object.fromEntries(url.searchParams), approve: true });
  const redirect = new URL(approved.redirect);
  if (redirect.origin !== siteOrigin || !redirect.searchParams.has('code')) throw new Error('Local OIDC approval failed');
  await api(siteOrigin, authorization, `${prefix}/finish`, Object.fromEntries(redirect.searchParams));
}

try {
  for (let i = 0; i < 8; i++) await unusedPort(base + i);
  for (const [name, repo] of Object.entries(repos)) await access(join(repo, 'node_modules')).catch(() => { throw new Error(`Install ${name}'s dependencies in ${repo} first (see docs/ops/joined-local.md)`); });
  state = await mkdtemp(join(tmpdir(), 'dba-joined-'));
  runtimeEnv.WRANGLER_REGISTRY_PATH = join(state, 'registry');
  const emptyEnv = join(state, 'empty.env');
  await writeFile(emptyEnv, '', { mode: 0o600 });
  const common = ['--local', '--env-file', emptyEnv];
  const start = (name, cwd, config, port, vars) => command(name, cwd, join(cwd, 'node_modules/.bin/wrangler'), ['dev', '--config', config, '--port', String(port), '--inspector-port', String(port + 4), '--persist-to', join(state, name), ...common, ...Object.entries(vars).flatMap(([key, value]) => ['--var', `${key}:${value}`])]);
  // A disposable issuer key per launch, so the resilience sample can sign test tokens and rotate it.
  const issuerPair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const { kty, crv, x, y, d } = await crypto.subtle.exportKey('jwk', issuerPair.privateKey);
  const issuerKeys = [{ kid: 'joined-local-1', jwk: { kty, crv, x, y, d } }];
  // Fake GitHub Actions, Google/Entra token services, Claude/ChatGPT client documents and chat
  // webhook receivers (B17 VX14): DBA reaches them through LOCAL_VENDOR_ORIGIN, Subetha's chat
  // deliveries through LOCAL_CHAT_ORIGIN. Both are honoured in local mode only.
  vendors = await startSampleVendors({ dbaOrigin: origin(0) });
  // Migrated checkouts meter against tally; older CI-pinned siblings still own their local
  // ledger. Start each migrated site's existing fake transport, never production credentials.
  const tallyBindings = {}; const tallies = {};
  for (const [name, relative] of Object.entries({ dba: 'test-utils/fake-tally.js', hashbin: 'test-utils/fake-tally.js', cronly: 'test-utils/fake-tally.js', subetha: 'workers/api/test/fake-tally.ts' })) {
    const path = join(repos[name], relative);
    try { await access(path); } catch { continue; }
    const { fakeTally } = await import(pathToFileURL(path).href);
    tallies[name] = fakeTally();
    const ledger = await startFakeTally(0, tallies[name]);
    ledgers.push(ledger);
    tallyBindings[name] = { TALLY_ORIGIN: `http://127.0.0.1:${ledger.port}`, TALLY_KEY: `tly_${name}_test` };
  }
  const workers = {};
  const launch = (name, cwd, config, port, vars) => { vars = { ...tallyBindings[name], ...vars }; workers[name] = { cwd, config, port, vars, task: start(name, cwd, config, port, vars) }; return workers[name].task; };
  const health = { dba: '/health', hashbin: '/health', cronly: '/health', subetha: '/v1/status' };
  // Stop and restart one Worker on its own state, for the outage and rotation cases.
  const control = {
    async stop(name) {
      const { task } = workers[name];
      try { process.kill(-task.child.pid, 'SIGTERM'); } catch { /* exited */ }
      const deadline = Date.now() + 5000;
      while (groupExists(task.child.pid) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
      if (groupExists(task.child.pid)) { try { process.kill(-task.child.pid, 'SIGKILL'); } catch { /* exited */ } }
      await new Promise(resolve => setTimeout(resolve, 500));
    },
    async start(name, vars = {}) {
      const worker = workers[name];
      await unusedPort(worker.port); await unusedPort(worker.port + 4);
      worker.vars = { ...worker.vars, ...vars };
      worker.task = start(name, worker.cwd, worker.config, worker.port, worker.vars);
      await ready(worker.task, `${origin(worker.port - base)}${health[name]}`);
    }
  };
  // Tally is not opted into this four-site fixture. Give its unopened link a distinct local
  // origin so the default port 8790 cannot alias Subetha when recording the docs examples.
  const joinedOrigins = { ...origins, 'tally.devicebasedauth.org': origin(4) };
  const dba = launch('dba', repos.dba, 'wrangler.local.toml', base, { APP_ORIGIN: origin(0), ISSUER: origin(0), STATUS_ORIGIN: `${origin(0)}/status`, JOINED_STUBS: 'false', LOCAL_JOINED_ORIGINS: JSON.stringify(joinedOrigins), ISSUER_KEYS: JSON.stringify(issuerKeys), LOCAL_VENDOR_ORIGIN: vendors.origin, PROVIDER_FLAGS: JSON.stringify({ anthropic_wif: true }) });
  // cronly needs a site-events key from the running DBA (operator, events:issue) and its own
  // disposable signing key, so DBA starts first.
  await ready(dba, `${origin(0)}/health`);
  const eventsKey = (await api(origin(0), 'LocalDev operator', '/api/v1/keys', { name: 'local site events', scopes: ['events:issue'] })).secret;
  const signing = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const siteEventKeys = JSON.stringify([{ kid: 'cronly-local-events', jwk: await crypto.subtle.exportKey('jwk', signing.privateKey) }]);
  // Hashbin signs its own events with an independent key and posts them to the local subetha.
  const hashbinSigning = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const hashbinEventKeys = JSON.stringify([{ kid: 'hashbin-local-events', jwk: await crypto.subtle.exportKey('jwk', hashbinSigning.privateKey) }]);
  const proofKeys = Object.fromEntries(['hashbin', 'cronly', 'subetha'].map(site => [site, crypto.randomUUID()]));
  const hashbin = launch('hashbin', repos.hashbin, 'wrangler.local.toml', base + 1, { DBA_ISSUER: origin(0), CONTENT_DOMAIN: origin(1), RUN_DOMAIN: `localhost:${base + 1}`, LOG_LEVEL: 'warn',
    DBA_EVENTS_KEY: eventsKey, SITE_EVENT_KEYS: hashbinEventKeys, LOCAL_SUBETHA_ORIGIN: origin(3), DBA_DOMAIN_PROOF_ORIGIN: origin(1), DBA_AUDIENCE_ACCOUNTS: 'operator', DBA_DOMAIN_PROOF_KEY: proofKeys.hashbin });
  const cronly = launch('cronly', repos.cronly, 'wrangler.local.toml', base + 2, { DBA_ISSUER: origin(0), APP_ORIGIN: origin(2), LOCAL_JOINED_ORIGINS: JSON.stringify(origins), DBA_EVENTS_KEY: eventsKey, SITE_EVENT_KEYS: siteEventKeys, DBA_AUDIENCE_ACCOUNTS: 'operator', DBA_DOMAIN_PROOF_KEY: proofKeys.cronly });
  const subApi = join(repos.subetha, 'workers/api');
  const localBin = join(subApi, 'node_modules/.bin/wrangler');
  await run('subetha migrations', subApi, localBin, ['d1', 'migrations', 'apply', 'DB', '--config', 'wrangler.jsonc', '--local', '--persist-to', join(state, 'subetha'), '--env-file', emptyEnv]);
  const subetha = launch('subetha', subApi, 'wrangler.jsonc', base + 3, { DBA_ISSUER: origin(0), BASE_URL: origin(3), DEV_BOOTSTRAP_SECRET: 'joined-local-only', LOCAL_CRONLY_ORIGIN: origin(2), LOCAL_CHAT_ORIGIN: vendors.origin, DBA_AUDIENCE_ACCOUNTS: 'operator', DBA_DOMAIN_PROOF_KEY: proofKeys.subetha });
  await Promise.all([ready(dba, `${origin(0)}/health`), ready(hashbin, `${origin(1)}/health`), ready(cronly, `${origin(2)}/health`), ready(subetha, `${origin(3)}/v1/status`)]);
  console.log('Four real local Workers started; fictional joined summaries are disabled.');
  for (const account of [OWNER, 'operator']) await api(origin(0), `LocalDev ${account}`, '/api/v1/dev/deposit', { amount_microdollars: 5000000 });
  await api(origin(1), `LocalDev ${OWNER}`, '/api/balance/dev-deposit', { amount_cents: 1000 });
  await api(origin(2), `LocalDev ${OWNER}`, '/api/dev/deposit', { amount_microdollars: 5000000 });
  const sub = await api(origin(3), '', '/v1/dev/bootstrap', { secret: 'joined-local-only', handle: 'joinedowner', credit_usd: 5 });
  await api(origin(0), 'LocalDev operator', '/api/v1/audiences/cronly.org', { revocation_webhook: `${origin(2)}/api/dba/events` }, 'PATCH');
  await api(origin(0), 'LocalDev operator', '/api/v1/audiences/hashbin.org', { revocation_webhook: `${origin(1)}/api/dba/events` }, 'PATCH');
  await link(origin(1), `LocalDev ${OWNER}`, '/api/auth/dba/link');
  // A Hashbin on tally pays from the linked DBA account's hashbin allowance: fund it in Hashbin's
  // local ledger (older pins keep their own balance, funded by dev-deposit above).
  // Subetha on tally does the same with its subetha allowance.
  for (const site of ['hashbin', 'subetha']) {
    if (!tallyBindings[site]) continue;
    for (const [path, body] of [['/v1/dev/topups', { credit_microdollars: 10_000_000 }], [`/v1/allowances/${site}`, { amount_microdollars: 10_000_000 }]]) {
      const r = await fetch(`${tallyBindings[site].TALLY_ORIGIN}${path}`, { method: 'POST', headers: { Authorization: `LocalDev ${OWNER}`, 'Content-Type': 'application/json', 'Idempotency-Key': `joined-${site}-${path}` }, body: JSON.stringify(body) });
      if (!r.ok) throw new Error(`${site}'s local ledger ${path}: ${r.status}`);
    }
  }
  await link(origin(2), `LocalDev ${OWNER}`, '/api/dba/link');
  await link(origin(3), `Bearer ${sub.token}`, '/v1/dba/link');
  const context = { dba: origin(0), hashbin: origin(1), cronly: origin(2), subetha: origin(3), owner: OWNER, subetha_account: sub.account_id, subetha_token: sub.token, issuer_keys: issuerKeys, vendors: vendors.origin, runner_env: vendors.runnerEnv, tallies };
  const contextPath = join(state, 'context.json');
  await writeFile(contextPath, JSON.stringify(context), { mode: 0o600 });
  // DBA_JOINED_ONLY=circle,jobs runs only those checks (and no docs examples), for working on one;
  // DBA_JOINED_ONLY=examples runs only the docs examples.
  const only = process.env.DBA_JOINED_ONLY ? new Set(process.env.DBA_JOINED_ONLY.split(',')) : null;
  const checks = {
    stack: () => verifyJoinedStack(context), jobs: () => verifyJoinedJobs(context), events: () => verifyJoinedEvents(context),
    'audience-setup': async () => {
      // The namespaces belong to the registered production names, so each local origin is previewed.
      for (const site of ['hashbin', 'cronly', 'subetha']) {
        const name = new URL(context[site]).host; const path = `/api/v1/audiences/${encodeURIComponent(name)}/setup`;
        const refused = await api(context.dba, `LocalDev ${OWNER}`, path, { preview: true });
        const ready = await api(context.dba, 'LocalDev operator', path, { preview: true });
        const registered = await api(context.dba, 'LocalDev operator', `/api/v1/audiences/${Object.keys(origins).find(n => n.startsWith(site))}`);
        const actions = a => a.catalog.map(e => e.action).sort().join();
        if (refused.outcome !== 'account_not_listed' || ready.outcome !== 'ready' || actions(ready.audience) !== actions(registered)) throw new Error(`${site}'s setup file: ${refused.outcome}, ${ready.outcome}${ready.detail ? ` (${ready.detail})` : ''}`);
      }
      console.log('audience setup: all three sibling Workers publish a usable setup file');
    },
    'domain-proof': async () => {
      const { secret } = await api(context.dba, `LocalDev ${OWNER}`, '/api/v1/keys', { name: 'local domain proof', scopes: ['audiences:write'] });
      for (const site of ['hashbin', 'cronly', 'subetha']) {
        const publisher = `${context[site]}${site === 'subetha' ? '/v1' : '/api'}/dba/domain-proof`;
        for (const mcp of [false, true]) {
          await verifyPublishedDomain({ publisher, publisherKey: proofKeys[site], authorization: `ApiKey ${secret}`, origin: context.dba, mcp });
          const removed = await fetch(`${context[site]}/.well-known/devicebasedauth.json`, { redirect: 'manual' });
          await removed.body?.cancel();
          if (removed.status !== 404) throw new Error(`${site} still serves a proof after cleanup (HTTP ${removed.status})`);
        }
      }
      console.log('domain proof: REST and MCP verified publication and cleanup on all three sibling Workers');
    },
    resilience: () => verifyJoinedResilience(context, control), vendors: () => verifyJoinedVendors(context),
    'apps-script': () => verifyJoinedAppsScript(context), 'link-events': () => verifyJoinedLinkEvents(context, vendors),
    ai: () => verifyJoinedAi(context, vendors), 'agent-session': () => verifyJoinedAgentSession(context, vendors),
    'session-webhooks': () => verifyJoinedSessionWebhooks(context, vendors), transform: () => verifyJoinedTransform(context, vendors),
    'device-to-device': async () => {
      // Bob's phone asks the joined owner's portal, through the real SubEtha (docs/samples/device-to-device).
      if (!existsSync(join(repos.subetha, 'workers/api/src/device-message.ts'))) return skipCheck('device-to-device: skipped, this SubEtha checkout does not take device messages yet');
      const { stdout } = await promisify(execFile)(process.execPath, [join(ROOT, 'docs/samples/device-to-device/portal-example.mjs')], { timeout: 150_000, env: { ...process.env, DBA_ORIGIN: context.dba, SUBETHA_ORIGIN: context.subetha, DBA_ALICE: OWNER, SUBETHA_TOPIC: '@joinedowner/front-door' } });
      if (!/^phone asks for the laptop: let in$[^]*^laptop signs in: welcome$[^]*: revoked$/m.test(stdout)) throw new Error(`device-to-device:\n${stdout}`);
      console.log('device-to-device: a message signed by one account\'s phone opened another\'s portal through SubEtha');
    },
    'publish-steps': () => verifyJoinedPublishSteps(context, vendors)
  };
  for (const [name, check] of Object.entries(checks)) if (!only || only.has(name)) await check();
  // The docs examples that need linked sibling accounts (todo/interactive_docs.md DX8), as the
  // joined owner whose hashbin, cronly and subetha accounts the checks above linked.
  if (!only || only.has('examples')) {
    const exampleProblems = await runExamples({ sites: { dba: context.dba, hashbin: context.hashbin, cronly: context.cronly, subetha: context.subetha, tally: origin(4) }, select: needsJoinedStack, ownerFor: () => OWNER, write: args.includes('--write-examples'), roots: exampleRoots({ hashbin: repos.hashbin, cronly: repos.cronly, subetha: repos.subetha }) });
    if (exampleProblems.length) throw new Error(`${exampleProblems.length} docs example problem(s) on the joined stack`);
  }
  // Last: it binds the owner's Hashbin account to a circle for good (B19 joined acceptance).
  if (!only || only.has('circle')) await verifyJoinedCircle(context, control);
  await writeFile(contextPath, JSON.stringify(context), { mode: 0o600 });
  if (args.includes('--check')) { await stop(); }
  else {
    await api(origin(0), `LocalDev ${OWNER}`, '/api/v1/joined', { sites: Object.keys(origins) });
    console.log(`DBA ${origin(0)}/app.html | Hashbin ${origin(1)} | Cronly ${origin(2)} | Subetha ${origin(3)}\nLocalDev user: ${OWNER}\nLocal sample context (mode 0600): ${contextPath}\nRun again: DBA_JOINED_CONTEXT=${contextPath} node docs/samples/joined-stack.mjs\nCtrl-C removes only this stack's disposable state.`);
    await new Promise((resolve, reject) => {
      for (const task of Object.values(workers).map(w => w.task)) task.child.once('exit', code => { if (!stopping) reject(new Error(`${task.name} exited (${code}):\n${task.log()}`)); });
    });
  }
} catch (error) {
  console.error(error.message);
  await stop();
  process.exitCode = 1;
}

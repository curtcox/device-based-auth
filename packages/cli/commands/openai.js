/**
 * `dba openai` commands:
 * - `dba openai usage` (VX10, OA9 §12.2): org Costs & Completions Usage with OPENAI_ADMIN_KEY
 *   locally, printed beside DBA OpenAI link fees.
 * - `dba openai login|status|logout|draft` (OA11 §14.4, D27): Sign in with ChatGPT plan-usage
 *   tokens kept locally in the OS secret store (never sent to devicebasedauth.org).
 */
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { UsageError } from '../errors.js';
import { keyStoreOption } from '../device-key.js';
import { pkcePair, newState, callbackCode } from '../vault.js';
import { fetchOpenaiUsage, summarizeDbaOpenaiLinks, formatOpenaiUsageReport } from '../openai-usage.js';
import {
  OPENAI_AUTH_ORIGIN, OPENAI_DEFAULT_MODEL, OPENAI_PLAN_SCOPES,
  discoverOpenaiAuth, registerOpenaiCliClient, openaiAuthorizeUrl, exchangeOpenaiCode,
  refreshOpenaiPlanToken, saveOpenaiPlanTokens, loadOpenaiPlanTokens, clearOpenaiPlanTokens,
  publicOpenaiPlanStatus, callOpenaiPlanResponses, draftInstructions
} from '../openai-login.js';
import { openaiVault } from './openai-vault.js';
import { out, note, usableDevice, readJsonFile, writePrivate, ensureDir } from './profile.js';

const WAIT_MS = 10 * 60 * 1000;

function planStore(profile) {
  const metaPath = join(profile.paths.dir, 'openai-plan.json');
  const files = {
    readJson: readJsonFile,
    writeJson: async (path, value) => { await ensureDir(profile.paths.dir); await writePrivate(path, JSON.stringify(value, null, 2)); },
    remove: path => rm(path, { force: true })
  };
  return { secrets: profile.secrets, files, metaPath, profileName: profile.paths.profile || 'default' };
}

async function runUsage(profile, options) {
  const openai = await fetchOpenaiUsage({
    adminKey: process.env.OPENAI_ADMIN_KEY,
    month: options.month,
    projectId: options.project,
    origin: options['openai-origin'] || 'https://api.openai.com'
  });

  let dba = null;
  if (!options['openai-only']) {
    const apiKey = process.env.DBA_API_KEY?.trim();
    let auth = null;
    if (apiKey) auth = { apiKey };
    else {
      try { auth = { device: await usableDevice(profile) }; } catch { auth = null; }
    }
    if (auth) {
      const listed = await profile.client.request('GET', '/api/v1/links', auth);
      dba = summarizeDbaOpenaiLinks(listed.items || [], openai.month);
    } else {
      note('dba openai usage: no DBA_API_KEY or enrolled device found; showing OpenAI totals only.');
    }
  }

  if (options.json) {
    out(JSON.stringify({ month: openai.month, openai, dba }, null, 2));
    return;
  }
  for (const line of formatOpenaiUsageReport({ month: openai.month, openai, dba })) out(line);
}

async function runLogin(profile, options) {
  const authOrigin = options['auth-origin'] || OPENAI_AUTH_ORIGIN;
  const scope = options.scope || OPENAI_PLAN_SCOPES;
  const keyStore = keyStoreOption({ flag: options['key-store'], env: process.env });
  const meta = await discoverOpenaiAuth(authOrigin);
  const { listening, callback } = loopback();
  const port = await listening;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  try {
    let clientId = options['client-id'];
    if (!clientId) {
      if (!meta.registration_endpoint) {
        throw new UsageError(`${authOrigin} did not advertise a registration_endpoint; pass --client-id.`);
      }
      clientId = await registerOpenaiCliClient(meta.registration_endpoint, redirectUri);
    }
    const { verifier, challenge } = await pkcePair();
    const state = newState();
    const url = openaiAuthorizeUrl(meta.authorization_endpoint, { clientId, redirectUri, challenge, state, scope });
    note('Sign in with ChatGPT in your browser (tokens stay on this machine and are never sent to DBA):');
    note(url);
    openBrowser(url);
    const code = callbackCode(await callback, state, meta.issuer);
    const tokens = await exchangeOpenaiCode(meta.token_endpoint, { code, clientId, redirectUri, verifier });
    const record = { ...tokens, issuer: meta.issuer || authOrigin, ...(meta.revocation_endpoint ? { revocation_endpoint: meta.revocation_endpoint } : {}) };
    const saved = await saveOpenaiPlanTokens(record, { ...planStore(profile), keyStore });
    const summary = publicOpenaiPlanStatus({ ...record, token_store: saved.storage });
    if (options.json) out(JSON.stringify(summary, null, 2));
    else {
      out(`Signed in to ChatGPT locally${summary.email ? ` as ${summary.email}` : ''}.`);
      out(`Stored in: ${saved.storage} (never sent to devicebasedauth.org).`);
    }
  } finally {
    callback.close();
  }
}

async function runStatus(profile, options) {
  const record = await loadOpenaiPlanTokens(planStore(profile));
  const summary = publicOpenaiPlanStatus(record);
  if (options.json) { out(JSON.stringify(summary, null, 2)); return; }
  if (!summary.signed_in) { out('Not signed in to ChatGPT locally. Run `dba openai login` to sign in.'); return; }
  out(`ChatGPT local plan session (${summary.storage}): ${summary.email || summary.sub || 'signed in'}`);
  out(`Expires: ${summary.expires_at || 'unknown'}${summary.expired ? ' (expired; will refresh on next use)' : ''}`);
  out(`Scopes:  ${summary.scope || '(none)'}`);
}

async function runLogout(profile, options) {
  const store = planStore(profile);
  const record = await loadOpenaiPlanTokens(store).catch(() => null);
  if (record?.revocation_endpoint && (record.refresh_token || record.access_token)) {
    await fetch(record.revocation_endpoint, {
      method: 'POST', redirect: 'manual',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token: record.refresh_token || record.access_token, client_id: record.client_id }).toString()
    }).catch(() => {});
  }
  const result = await clearOpenaiPlanTokens(store);
  if (options.json) out(JSON.stringify(result, null, 2));
  else out(result.cleared ? 'Removed local ChatGPT plan tokens.' : 'No local ChatGPT plan tokens were stored.');
}

async function runDraft(profile, options, promptArgs) {
  const prompt = promptArgs.join(' ').trim();
  if (!prompt) throw new UsageError('Usage: dba openai draft --kind grant|manifest [--model MODEL] "<description>"');
  const instructions = draftInstructions(options.kind || 'grant');
  const store = planStore(profile);
  const loaded = await loadOpenaiPlanTokens(store);
  if (!loaded) throw new UsageError('Not signed in to ChatGPT locally. Run `dba openai login` first.');
  const { record, refreshed } = await refreshOpenaiPlanToken(loaded);
  if (refreshed) {
    await saveOpenaiPlanTokens(record, { ...store, keyStore: record.token_store === 'file' ? 'file' : 'auto' });
  }
  const text = await callOpenaiPlanResponses({
    accessToken: record.access_token,
    apiOrigin: options['openai-origin'] || 'https://api.openai.com',
    model: options.model || OPENAI_DEFAULT_MODEL,
    instructions,
    input: prompt
  });
  out(text);
}

export async function openaiCommand(profile, { options, positionals }) {
  const sub = positionals[0];
  if (sub === 'usage') return runUsage(profile, options);
  if (sub === 'login') return runLogin(profile, options);
  if (sub === 'status') return runStatus(profile, options);
  if (sub === 'logout') return runLogout(profile, options);
  if (sub === 'draft') return runDraft(profile, options, positionals.slice(1));
  if (sub === 'vault') return openaiVault(profile, options, positionals.slice(1));
  throw new UsageError(
    'Usage: dba openai usage|login|status|logout|draft|vault\n' +
    '  dba openai usage [--month YYYY-MM] [--project proj_…] [--openai-origin URL] [--openai-only] [--json]\n' +
    '  dba openai login [--auth-origin URL] [--client-id ID] [--scope "…"] [--key-store auto|os|file] [--json]\n' +
    '  dba openai status [--json]\n' +
    '  dba openai logout [--json]\n' +
    '  dba openai draft --kind grant|manifest [--model MODEL] "<description>"\n' +
    '  dba openai vault add --vault vault_… [--resource gateway|MCP-URL] [--scope "ACTIONS"] [--print]'
  );
}

function loopback() {
  let resolveUrl; let rejectUrl;
  const received = new Promise((resolve, reject) => { resolveUrl = resolve; rejectUrl = reject; });
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (url.pathname !== '/callback') { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }).end('Done. You can close this tab and return to the terminal.\n');
    resolveUrl(`http://127.0.0.1${req.url}`);
  });
  const timer = setTimeout(() => rejectUrl(new Error('No answer from the browser within 10 minutes')), WAIT_MS);
  const listening = new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(server.address().port)); });
  const callback = received.finally(() => clearTimeout(timer));
  callback.close = () => { clearTimeout(timer); server.close(); };
  return { listening, callback };
}

function openBrowser(url) {
  const [command, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['explorer.exe', [url]] : ['xdg-open', [url]];
  try { spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => {}).unref(); } catch { /* printed above */ }
}

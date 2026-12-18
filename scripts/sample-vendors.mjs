// Fake vendors for the docs samples (task B17, VX14): one HTTP server that stands in for GitHub
// Actions' OIDC issuer and token request endpoint, Google STS and IAM Credentials, and Entra's
// token endpoint, built from the in-process fakes in test-utils/fakes/.
//
// The local server reaches it through LOCAL_VENDOR_ORIGIN (src/utils/vendor-fetch.js): a call to
// https://<host>/<path> arrives here as /<host>/<path>. A sample's job gets the GitHub Actions
// environment a real runner would set (ACTIONS_ID_TOKEN_REQUEST_URL and _TOKEN, GITHUB_REPOSITORY_ID,
// …), and the vendor rules a person would create in a console are added with `apply(output)` from
// the setup snippets the sample prints, the way the harness approves enrollment links it prints.
import { createServer } from 'node:http';
import { fakeOidcIssuer, combineFetchers } from '../test-utils/fakes/oidc-issuer.js';
import { fakeSts } from '../test-utils/fakes/sts.js';
import { fakeCloudflareSts } from '../test-utils/fakes/cloudflare-sts.js';
import { fakeClientAssertion } from '../test-utils/fakes/client-assertion.js';
import { createFakeMcpClient } from '../test-utils/fakes/mcp-client.js';
import { KNOWN_CLIENTS } from '../src/auth/known-clients.js';

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com';
/** The repository the fake runner runs in (numeric ids, as GitHub's default environment has them). */
export const SAMPLE_REPOSITORY = { id: '712345678', owner_id: '1234567', name: 'sample-org/site', ref: 'refs/heads/main' };
/** A test Apps Script project and its effective user; this fake token is reused between calls. */
/** The cloudflare-sts broker the fake vendors run (^oidc-broker-links). */
export const SAMPLE_BROKER = 'https://cloudflare-sts-api.example.workers.dev';
export const SAMPLE_SCRIPT = { client_id: '123456789012-samplescript.apps.googleusercontent.com', subject: '104857600000000000001' };

// Chat services' incoming-webhook hosts (subetha's chat formats); deliveries are recorded in `chat`.
const CHAT_HOST = /^(chat\.googleapis\.com|[a-z0-9.-]+\.(logic\.azure\.com|environment\.api\.powerplatform\.com))$/;

/**
 * Start the fake vendors. dbaOrigin: the local DBA server, whose workload JWKS the fake STS trusts.
 * Hosts each known CIMD client's document and ChatGPT's disposable assertion keys.
 * Returns { origin, runnerEnv, apply(output), chat, close() }; `chat` collects what a
 * relay posted to a Teams Workflows or Google Chat webhook URL ({ host, path, query, body }).
 */
export async function startSampleVendors({ dbaOrigin }) {
  const github = await fakeOidcIssuer({ issuer: GITHUB_ISSUER });
  const google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  const scriptToken = await google.token({ aud: SAMPLE_SCRIPT.client_id, azp: SAMPLE_SCRIPT.client_id, sub: SAMPLE_SCRIPT.subject, jti: undefined }, { lifetime: 3600 });
  const sts = fakeSts({ issuer: `${dbaOrigin}/workload`, jwks: async () => (await fetch(`${dbaOrigin}/workload/jwks.json`)).json() });
  const broker = fakeCloudflareSts({ broker: SAMPLE_BROKER, issuer: `${dbaOrigin}/workload`, jwks: async () => (await fetch(`${dbaOrigin}/workload/jwks.json`)).json() });
  const vendors = combineFetchers(github.fetcher, google.fetcher, sts.fetcher, broker.fetcher);
  const runnerToken = crypto.randomUUID();
  const chatgpt = KNOWN_CLIENTS.find(p => p.id === 'chatgpt');
  const assertion = await fakeClientAssertion(chatgpt.cimd);
  const documents = { [assertion.jwksUri]: assertion.jwks() };
  for (const profile of KNOWN_CLIENTS.filter(p => p.cimd)) {
    const client = createFakeMcpClient({ profile, origin: dbaOrigin, fetch, approve: async () => ({}), ...(profile === chatgpt ? { assertion } : {}) });
    documents[profile.cimd] = client.cimdDocument();
  }
  let runs = 0;
  const chat = [];
  const models = new Map();
  const modelCalls = [];
  const sessions = new Map();

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://fake');
      const chunks = []; for await (const chunk of req) chunks.push(chunk);
      // The fake client proves possession through the harness, without exporting its private key.
      // Reuse the disposable runner secret; assertions can name only this launch's token endpoint.
      if (url.pathname === '/_sample/client-assertion') {
        if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${runnerToken}`) return send(res, 401, { message: 'bad runner token' });
        return send(res, 200, { assertion: await assertion.sign(`${dbaOrigin}/oauth/token`) });
      }
      if (url.pathname === '/_sample/apps-script-token') return send(res, 200, { token: scriptToken, ...SAMPLE_SCRIPT });
      // The runner's token request endpoint (what ACTIONS_ID_TOKEN_REQUEST_URL points at).
      if (url.pathname === '/actions/id-token') {
        if (req.headers.authorization !== `Bearer ${runnerToken}`) return send(res, 401, { message: 'bad runner token' });
        const run = String(++runs);
        const value = await github.token({ aud: url.searchParams.get('audience') || 'https://github.com/sample-org', sub: `repo:${SAMPLE_REPOSITORY.name}:ref:${SAMPLE_REPOSITORY.ref}`, repository: SAMPLE_REPOSITORY.name, repository_id: SAMPLE_REPOSITORY.id, repository_owner_id: SAMPLE_REPOSITORY.owner_id, ref: SAMPLE_REPOSITORY.ref, sha: 'a'.repeat(40), workflow_ref: `${SAMPLE_REPOSITORY.name}/.github/workflows/publish.yml@${SAMPLE_REPOSITORY.ref}`, event_name: 'push', run_id: run, run_attempt: '1', runner_environment: 'github-hosted' }, { alg: 'RS256' });
        return send(res, 200, { value });
      }
      // What the chat webhook URLs received, for a sample to check (local fake only).
      if (url.pathname === '/_sample/chat') return send(res, 200, { items: chat });
      // Anything else is a vendor call the local server redirected: /<host>/<path>.
      const [, host, ...rest] = url.pathname.split('/');
      const target = `https://${host}/${rest.join('/')}`;
      if (req.method === 'GET' && Object.hasOwn(documents, target)) return send(res, 200, documents[target]);
      if (req.method === 'POST' && CHAT_HOST.test(host)) {
        chat.push({ host, path: `/${rest.join('/')}`, query: url.search, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
        return send(res, 200, {});
      }
      // A fake Managed Agents Sessions API: a started session is idle, its last message echoes the input.
      if (host === 'api.anthropic.com' && rest[0] === 'v1' && rest[1] === 'sessions') {
        const id = rest[2]; const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
        if (req.method === 'POST' && !id) {
          const session = { type: 'session', id: `sesn_${sessions.size + 1}fake`, status: 'running', request: body };
          sessions.set(session.id, session);
          return send(res, 200, { type: 'session', id: session.id, status: 'running' });
        }
        const session = sessions.get(id);
        if (!session) return send(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'No such session' } });
        if (rest[3] === 'events') {
          const said = session.request.initial_events.flatMap(e => e.content ?? []).map(c => c.text).join(' | ');
          return send(res, 200, { data: [{ type: 'session.status_running' }, { type: 'agent.message', content: [{ type: 'text', text: `Fake agent heard: ${said}` }] }, { type: 'session.status_idle', stop_reason: { type: 'end_turn' } }], next_page: null });
        }
        return send(res, 200, { type: 'session', id, status: 'idle', metadata: session.request.metadata ?? {} });
      }
      const model = rest.join('/').match(/\/publishers\/google\/models\/([^/:]+):generateContent$/)?.[1];
      if (req.method === 'POST' && (host === 'aiplatform.googleapis.com' || host.endsWith('-aiplatform.googleapis.com')) && model) {
        const status = models.get(decodeURIComponent(model)) ?? 200;
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        modelCalls.push({ model: decodeURIComponent(model), body });
        // JSON when the caller asked for structured output, else plain text (cronly's ai action).
        // A structured answer fits its schema: each enum's first value, ['fake'] for arrays, `fake <name>` for strings.
        const properties = body.generationConfig?.responseSchema?.properties || {};
        const text = body.generationConfig?.responseMimeType === 'application/json' ? JSON.stringify(Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name, schema.enum ? schema.enum[0] : schema.type === 'array' ? ['fake'] : `fake ${name}`]))) : 'Fake model answer';
        return send(res, status, status === 200 ? { candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] } : { error: { message: 'Fake model refusal' } }, status === 429 ? { 'Retry-After': '60' } : {});
      }
      const headers = {};
      for (let i = 0; i < req.rawHeaders.length; i += 2) headers[req.rawHeaders[i]] = req.rawHeaders[i + 1];
      const answer = await vendors(`https://${host}/${rest.join('/')}${url.search}`, { method: req.method, headers, body: chunks.length ? Buffer.concat(chunks).toString('utf8') : undefined });
      res.writeHead(answer.status, { 'Content-Type': answer.headers.get('Content-Type') || 'application/json' }).end(Buffer.from(await answer.arrayBuffer()));
    } catch (error) { send(res, 500, { message: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`;
  const applied = new Set();
  return {
    origin,
    /** What a GitHub-hosted runner sets for a job with `permissions: id-token: write`. */
    runnerEnv: { GITHUB_ACTIONS: 'true', ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/actions/id-token`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: runnerToken, GITHUB_REPOSITORY: SAMPLE_REPOSITORY.name, GITHUB_REPOSITORY_ID: SAMPLE_REPOSITORY.id, GITHUB_REPOSITORY_OWNER_ID: SAMPLE_REPOSITORY.owner_id, GITHUB_REF: SAMPLE_REPOSITORY.ref },
    /** Do what the printed gcloud / az setup snippets say: one exact rule per subject. */
    apply(output) {
      for (const [line, subject] of output.matchAll(/^gcloud iam workload-identity-pools .*assertion\.sub == "([^"]+)".*$/gm)) {
        if (applied.has(line)) continue;
        applied.add(line); sts.rules.push({ provider: 'google', exact: subject });
      }
      for (const [line, subject] of output.matchAll(/^Add a rule matching subject exactly "([^"]+)" and audience "https:\/\/api\.anthropic\.com".*$/gm)) {
        if (applied.has(line)) continue;
        applied.add(line); sts.rules.push({ provider: 'anthropic', exact: subject });
      }
      // A cloudflare-sts policy.cedar: the Admit and Profile permits, each pinned to one subject.
      for (const [line, action, name, subject] of output.matchAll(/^permit \(principal, action == (Admit|Profile)::Action::"([^"]+)", resource\)\nwhen \{ context\.sub == "([^"]+)" \};$/gm)) {
        if (applied.has(line)) continue;
        applied.add(line);
        if (action === 'Admit') broker.admit.push(subject); else (broker.profiles[name] ??= []).push(subject);
      }
      for (const [line, clientId, json] of output.matchAll(/^az ad app federated-credential create --id (\S+) --parameters '(\{.*\})'$/gm)) {
        if (applied.has(line)) continue;
        applied.add(line); sts.rules.push({ provider: 'microsoft', client_id: clientId, exact: JSON.parse(json).subject });
      }
    },
    chat,
    /** Local test control only: no public route can change the fake model's answers. */
    setModelStatus(model, status) { models.set(model, status); },
    /** The generateContent bodies the fake model received (local test control only). */
    modelCalls,
    /** The sessions the fake Managed Agents API started, with their requests (local test control only). */
    sessions,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

function send(res, status, body, headers = {}) { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body)); }

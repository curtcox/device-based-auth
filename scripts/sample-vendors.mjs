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

/** The in-process fakes: GitHub's and Google's issuers, the two STSes, and the documents CIMD clients host. */
async function vendorFakes(dbaOrigin) {
  const github = await fakeOidcIssuer({ issuer: GITHUB_ISSUER });
  const google = await fakeOidcIssuer({ issuer: 'https://accounts.google.com' });
  const scriptToken = await google.token({ aud: SAMPLE_SCRIPT.client_id, azp: SAMPLE_SCRIPT.client_id, sub: SAMPLE_SCRIPT.subject, jti: undefined }, { lifetime: 3600 });
  const jwks = async () => (await fetch(`${dbaOrigin}/workload/jwks.json`)).json();
  const sts = fakeSts({ issuer: `${dbaOrigin}/workload`, jwks });
  const broker = fakeCloudflareSts({ broker: SAMPLE_BROKER, issuer: `${dbaOrigin}/workload`, jwks });
  const chatgpt = KNOWN_CLIENTS.find(p => p.id === 'chatgpt');
  const assertion = await fakeClientAssertion(chatgpt.cimd);
  const documents = { [assertion.jwksUri]: assertion.jwks() };
  for (const profile of KNOWN_CLIENTS.filter(p => p.cimd)) {
    const client = createFakeMcpClient({ profile, origin: dbaOrigin, fetch, approve: async () => ({}), ...(profile === chatgpt ? { assertion } : {}) });
    documents[profile.cimd] = client.cimdDocument();
  }
  return { github, scriptToken, sts, broker, assertion, documents, vendors: combineFetchers(github.fetcher, google.fetcher, sts.fetcher, broker.fetcher) };
}

const text = chunks => Buffer.concat(chunks).toString('utf8');

/** The harness's own routes: the fake client's assertions, the Apps Script token, the runner's token endpoint, chat deliveries. */
const HARNESS_ROUTES = {
  // The fake client proves possession through the harness, without exporting its private key.
  // Reuse the disposable runner secret; assertions can name only this launch's token endpoint.
  '/_sample/client-assertion': async ({ req, res }, f) => {
    if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${f.runnerToken}`) return send(res, 401, { message: 'bad runner token' });
    return send(res, 200, { assertion: await f.assertion.sign(`${f.dbaOrigin}/oauth/token`) });
  },
  '/_sample/apps-script-token': ({ res }, f) => send(res, 200, { token: f.scriptToken, ...SAMPLE_SCRIPT }),
  // The runner's token request endpoint (what ACTIONS_ID_TOKEN_REQUEST_URL points at).
  '/actions/id-token': async ({ req, res, url }, f) => {
    if (req.headers.authorization !== `Bearer ${f.runnerToken}`) return send(res, 401, { message: 'bad runner token' });
    const run = String(++f.runs);
    const value = await f.github.token({ aud: url.searchParams.get('audience') || 'https://github.com/sample-org', sub: `repo:${SAMPLE_REPOSITORY.name}:ref:${SAMPLE_REPOSITORY.ref}`, repository: SAMPLE_REPOSITORY.name, repository_id: SAMPLE_REPOSITORY.id, repository_owner_id: SAMPLE_REPOSITORY.owner_id, ref: SAMPLE_REPOSITORY.ref, sha: 'a'.repeat(40), workflow_ref: `${SAMPLE_REPOSITORY.name}/.github/workflows/publish.yml@${SAMPLE_REPOSITORY.ref}`, event_name: 'push', run_id: run, run_attempt: '1', runner_environment: 'github-hosted' }, { alg: 'RS256' });
    return send(res, 200, { value });
  },
  // What the chat webhook URLs received, for a sample to check (local fake only).
  '/_sample/chat': ({ res }, f) => send(res, 200, { items: f.chat })
};

/** A fake Managed Agents Sessions API: a started session is idle, its last message echoes the input. */
function anthropicSessions({ req, res, rest, chunks }, f) {
  const id = rest[2]; const body = chunks.length ? JSON.parse(text(chunks)) : null;
  if (req.method === 'POST' && !id) {
    const session = { type: 'session', id: `sesn_${f.sessions.size + 1}fake`, status: 'running', request: body };
    f.sessions.set(session.id, session);
    return send(res, 200, { type: 'session', id: session.id, status: 'running' });
  }
  const session = f.sessions.get(id);
  if (!session) return send(res, 404, { type: 'error', error: { type: 'not_found_error', message: 'No such session' } });
  if (rest[3] === 'events') {
    const said = session.request.initial_events.flatMap(e => e.content ?? []).map(c => c.text).join(' | ');
    return send(res, 200, { data: [{ type: 'session.status_running' }, { type: 'agent.message', content: [{ type: 'text', text: `Fake agent heard: ${said}` }] }, { type: 'session.status_idle', stop_reason: { type: 'end_turn' } }], next_page: null });
  }
  return send(res, 200, { type: 'session', id, status: 'idle', metadata: session.request.metadata ?? {} });
}

/**
 * JSON when the caller asked for structured output, else plain text (cronly's ai action). A
 * structured answer fits its schema: each enum's first value, ['fake'] for arrays, `fake <name>` for strings.
 */
function modelAnswer(body) {
  if (body.generationConfig?.responseMimeType !== 'application/json') return 'Fake model answer';
  const properties = body.generationConfig?.responseSchema?.properties || {};
  return JSON.stringify(Object.fromEntries(Object.entries(properties).map(([name, schema]) => [name, schema.enum ? schema.enum[0] : schema.type === 'array' ? ['fake'] : `fake ${name}`])));
}

/** A fake Vertex AI generateContent, whose status per model a test may set. */
function vertexModel({ res, chunks }, f, model) {
  const status = f.models.get(model) ?? 200;
  const body = JSON.parse(text(chunks) || '{}');
  f.modelCalls.push({ model, body });
  return send(res, status, status === 200 ? { candidates: [{ content: { role: 'model', parts: [{ text: modelAnswer(body) }] }, finishReason: 'STOP' }] } : { error: { message: 'Fake model refusal' } }, status === 429 ? { 'Retry-After': '60' } : {});
}

/** The Vertex AI model a request names, when it is a generateContent call. */
function vertexModelName({ req, host, rest }) {
  if (req.method !== 'POST' || !(host === 'aiplatform.googleapis.com' || host.endsWith('-aiplatform.googleapis.com'))) return null;
  const model = rest.join('/').match(/\/publishers\/google\/models\/([^/:]+):generateContent$/)?.[1];
  return model ? decodeURIComponent(model) : null;
}

/** Pass the call to the in-process vendor fakes and copy their answer back. */
async function forward({ req, res, host, rest, url, chunks }, f) {
  const headers = {};
  for (let i = 0; i < req.rawHeaders.length; i += 2) headers[req.rawHeaders[i]] = req.rawHeaders[i + 1];
  const answer = await f.vendors(`https://${host}/${rest.join('/')}${url.search}`, { method: req.method, headers, body: chunks.length ? text(chunks) : undefined });
  res.writeHead(answer.status, { 'Content-Type': answer.headers.get('Content-Type') || 'application/json' }).end(Buffer.from(await answer.arrayBuffer()));
}

/** A vendor call the local server redirected: /<host>/<path>. */
function vendorCall(ctx, f) {
  const { req, res, host, rest, url, chunks } = ctx;
  const target = `https://${host}/${rest.join('/')}`;
  if (req.method === 'GET' && Object.hasOwn(f.documents, target)) return send(res, 200, f.documents[target]);
  if (req.method === 'POST' && CHAT_HOST.test(host)) {
    f.chat.push({ host, path: `/${rest.join('/')}`, query: url.search, body: JSON.parse(text(chunks)) });
    return send(res, 200, {});
  }
  if (host === 'api.anthropic.com' && rest[0] === 'v1' && rest[1] === 'sessions') return anthropicSessions(ctx, f);
  const model = vertexModelName(ctx);
  if (model) return vertexModel(ctx, f, model);
  return forward(ctx, f);
}

async function handle(req, res, f) {
  try {
    const url = new URL(req.url, 'http://fake');
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (Object.hasOwn(HARNESS_ROUTES, url.pathname)) return await HARNESS_ROUTES[url.pathname]({ req, res, url }, f);
    const [, host, ...rest] = url.pathname.split('/');
    return await vendorCall({ req, res, url, chunks, host, rest }, f);
  } catch (error) { send(res, 500, { message: error.message }); }
}

/**
 * Do what the printed gcloud / az setup snippets and cloudflare-sts policies say: one exact rule
 * per subject, each line applied once.
 */
function applier(sts, broker) {
  const applied = new Set();
  const each = (output, pattern, add) => {
    for (const match of output.matchAll(pattern)) {
      if (applied.has(match[0])) continue;
      applied.add(match[0]); add(...match.slice(1));
    }
  };
  return output => {
    each(output, /^gcloud iam workload-identity-pools .*assertion\.sub == "([^"]+)".*$/gm, subject => sts.rules.push({ provider: 'google', exact: subject }));
    each(output, /^Add a rule matching subject exactly "([^"]+)" and audience "https:\/\/api\.anthropic\.com".*$/gm, subject => sts.rules.push({ provider: 'anthropic', exact: subject }));
    // A cloudflare-sts policy.cedar: the Admit and Profile permits, each pinned to one subject.
    each(output, /^permit \(principal, action == (Admit|Profile)::Action::"([^"]+)", resource\)\nwhen \{ context\.sub == "([^"]+)" \};$/gm, (action, name, subject) => {
      if (action === 'Admit') broker.admit.push(subject); else (broker.profiles[name] ??= []).push(subject);
    });
    each(output, /^az ad app federated-credential create --id (\S+) --parameters '(\{.*\})'$/gm, (clientId, json) => sts.rules.push({ provider: 'microsoft', client_id: clientId, exact: JSON.parse(json).subject }));
  };
}

/**
 * Start the fake vendors. dbaOrigin: the local DBA server, whose workload JWKS the fake STS trusts.
 * Hosts each known CIMD client's document and ChatGPT's disposable assertion keys.
 * Returns { origin, runnerEnv, apply(output), chat, close() }; `chat` collects what a
 * relay posted to a Teams Workflows or Google Chat webhook URL ({ host, path, query, body }).
 */
export async function startSampleVendors({ dbaOrigin }) {
  const fakes = await vendorFakes(dbaOrigin);
  const f = { ...fakes, dbaOrigin, runnerToken: crypto.randomUUID(), runs: 0, chat: [], models: new Map(), modelCalls: [], sessions: new Map() };
  const server = createServer((req, res) => handle(req, res, f));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://localhost:${server.address().port}`;
  return {
    origin,
    /** What a GitHub-hosted runner sets for a job with `permissions: id-token: write`. */
    runnerEnv: { GITHUB_ACTIONS: 'true', ACTIONS_ID_TOKEN_REQUEST_URL: `${origin}/actions/id-token`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: f.runnerToken, GITHUB_REPOSITORY: SAMPLE_REPOSITORY.name, GITHUB_REPOSITORY_ID: SAMPLE_REPOSITORY.id, GITHUB_REPOSITORY_OWNER_ID: SAMPLE_REPOSITORY.owner_id, GITHUB_REF: SAMPLE_REPOSITORY.ref },
    apply: applier(f.sts, f.broker),
    chat: f.chat,
    /** Local test control only: no public route can change the fake model's answers. */
    setModelStatus(model, status) { f.models.set(model, status); },
    /** The generateContent bodies the fake model received (local test control only). */
    modelCalls: f.modelCalls,
    /** The sessions the fake Managed Agents API started, with their requests (local test control only). */
    sessions: f.sessions,
    close: () => new Promise(resolve => server.close(resolve))
  };
}

function send(res, status, body, headers = {}) { res.writeHead(status, { 'Content-Type': 'application/json', ...headers }).end(JSON.stringify(body)); }

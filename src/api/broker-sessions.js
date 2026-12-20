import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { BROKER_MAX_BODY, FAMILIES, vendorError } from '../services/broker.js';
import { recordLinkResult, requireModelGrant } from './broker.js';
import { MINUTE } from '../utils/time.js';

const FAMILY = 'claude-agents';
const AGENT_ID = /^agent_[A-Za-z0-9]{1,100}$/;
const ENVIRONMENT_ID = /^env_[A-Za-z0-9]{1,100}$/;
export const SESSION_ID = /^sesn_[A-Za-z0-9]{1,100}$/;
const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const PAGE = /^[A-Za-z0-9_=-]{1,512}$/;
// Events a session may start with (Managed Agents accepts no other kinds in initial_events).
const START_EVENTS = ['user.message', 'user.define_outcome'];
// Members that would hand the agent credentials, files or a different configuration: off until a
// grant can name them (VX10 hygiene, as tools are on /claude/messages).
const FORBIDDEN = ['vault_ids', 'resources'];
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Check a session request: { agent, environment_id, title?, initial_events?, budget?, metadata?,
 * link? }. `agent` is an id or { type: "agent", id, version? }: never agent_with_overrides, which
 * could change the agent's model, tools or MCP servers for this session.
 */
export function cleanSessionRequest(input) {
  assert(object(input), 'invalid_request', 'The body must be a JSON object');
  const { link, ...body } = input;
  const agent = typeof body.agent === 'string' ? { id: body.agent } : body.agent;
  assert(object(agent) && AGENT_ID.test(agent.id ?? '') && (typeof body.agent === 'string' || agent.type === 'agent') && Object.keys(agent).every(k => ['type', 'id', 'version'].includes(k)) && (agent.version === undefined || Number.isSafeInteger(agent.version)),
    'invalid_agent', 'agent must be an agent id (agent_…) or { type: "agent", id, version? }; per-session overrides are not forwarded');
  assert(typeof body.environment_id === 'string' && ENVIRONMENT_ID.test(body.environment_id), 'invalid_environment', 'environment_id must be an environment id (env_…)');
  const forbidden = FORBIDDEN.filter(k => body[k] !== undefined);
  assert(!forbidden.length, 'resources_not_allowed', `The broker does not forward ${forbidden.join(', ')} yet: vaults and mounted resources are off until a grant can allow them`, 400, { members: forbidden });
  const known = ['agent', 'environment_id', 'title', 'initial_events', 'budget', 'metadata'];
  const unknown = Object.keys(body).filter(k => !known.includes(k));
  assert(!unknown.length, 'invalid_request', `Unknown members: ${unknown.join(', ')}`);
  assert(body.title === undefined || (typeof body.title === 'string' && body.title.length <= 200), 'invalid_request', 'title must be at most 200 characters');
  assert(body.initial_events === undefined || (Array.isArray(body.initial_events) && body.initial_events.length <= 50 && body.initial_events.every(e => object(e) && START_EVENTS.includes(e.type))), 'invalid_events', 'initial_events must be at most 50 user.message or user.define_outcome events');
  assert(body.budget === undefined || (object(body.budget) && body.budget.type === 'limit' && /^[1-9]\d{0,9}$/.test(body.budget.max_list_cost?.amount ?? '') && body.budget.max_list_cost.currency === 'USD'), 'invalid_budget', 'budget must be { type: "limit", max_list_cost: { amount: "<cents>", currency: "USD" } }');
  assert(body.metadata === undefined || (object(body.metadata) && Object.keys(body.metadata).length <= 8 && Object.values(body.metadata).every(v => typeof v === 'string' && v.length <= 512)), 'invalid_request', 'metadata must be at most 8 string values');
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  return { agentId: agent.id, link, body };
}

function dbaHeaders(paid) {
  const headers = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (paid.event_cost_microdollars) headers['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  return headers;
}

/** One vendor call through the paid link, answered in the broker's shape. */
async function forward(env, auth, request, paid, url, init) {
  const spec = FAMILIES[FAMILY].routes[paid.provider];
  let response;
  try {
    response = await vendorFetch(env)(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(MINUTE), headers: { ...spec.headers(paid.access_token, request), ...(init.body ? { 'Content-Type': 'application/json' } : {}) } });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const headers = dbaHeaders(paid);
  if (response.status === 429 && response.headers.has('Retry-After')) headers['Retry-After'] = response.headers.get('Retry-After');
  const text = await response.text();
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, text.slice(0, 8192));
    return { response: new Response(JSON.stringify(error.body), { status: error.status, headers }), ok: false };
  }
  return { response: new Response(text, { status: response.status, headers }), ok: true, text };
}

/**
 * POST /api/v1/claude/sessions (task B17 VX10 sessions adapter; AN §13.1): start a session of
 * one of the user's own Managed Agents through their Anthropic link. Needs models:invoke; a device
 * grant names the agents it may start as resources (claude-agents/agent_…). The answer is
 * Anthropic's session object; DBA remembers which link and agent made it (nothing of its content)
 * so retrieving it and its events uses the same link and grant. Charges broker_fee.
 */
export async function brokerSessionCreate(route, request, env, auth) {
  let input;
  try { input = JSON.parse(await readText(request, BROKER_MAX_BODY)); } catch (error) { if (error.code) throw error; assert(false, 'invalid_json', 'The body is not valid JSON'); }
  const { agentId, link, body } = cleanSessionRequest(input);
  const cap = requireModelGrant(auth, FAMILY, agentId, undefined, link);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: FAMILY, link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[FAMILY].routes[paid.provider];
  const answer = await forward(env, auth, request, paid, spec.url(paid), { method: 'POST', body: JSON.stringify(body) });
  if (!answer.ok) return answer.response;
  let id;
  try { id = JSON.parse(answer.text)?.id; } catch { id = undefined; }
  if (typeof id === 'string' && SESSION_ID.test(id)) {
    try { await rpc(env.ACCOUNTS, auth.account, 'broker-response-save', { id, family: FAMILY, link: paid.link, model: agentId }); }
    catch { answer.response.headers.set('DBA-Session', 'not-remembered'); }
  }
  return answer.response;
}

/** `limit` and `page` only, checked before anything is charged. */
function eventsQuery(params) {
  assert([...params.keys()].every(k => k === 'limit' || k === 'page'), 'invalid_request', 'Only limit and page are allowed here');
  const limit = params.get('limit'); const page = params.get('page');
  assert(limit === null || (/^\d{1,4}$/.test(limit) && Number(limit) >= 1 && Number(limit) <= 1000), 'invalid_request', 'limit must be 1–1000');
  assert(page === null || PAGE.test(page), 'invalid_request', 'page must be a page token from the previous answer');
  const query = new URLSearchParams({ ...(limit ? { limit } : {}), ...(page ? { page } : {}) }).toString();
  return query ? `?${query}` : '';
}

/**
 * GET /api/v1/claude/sessions/:id and GET …/:id/events (?limit, ?page): a session this account
 * started through the broker in the last 30 days, through the same link and under the same agent
 * grant. Each call charges broker_fee; vendor errors as anthropic_<status>.
 */
export async function brokerSessionRead(route, request, env, auth) {
  const id = route.params.id;
  assert(SESSION_ID.test(id), 'invalid_session_id', 'id must be a session id (sesn_…)');
  const events = route.events === true;
  const query = events ? eventsQuery(new URL(request.url).searchParams) : '';
  const made = await rpc(env.ACCOUNTS, auth.account, 'broker-response-get', { id });
  assert(made.family === FAMILY, 'response_not_found', 'No session with that id was started through this account', 404);
  const cap = requireModelGrant(auth, FAMILY, made.model, undefined, made.link);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: FAMILY, link: made.link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[FAMILY].routes[paid.provider];
  return (await forward(env, auth, request, paid, `${spec.followUp(paid, id)}${events ? `/events${query}` : ''}`, { method: 'GET' })).response;
}

import { assert, isObject } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { checkLink, readBrokerJson } from '../services/broker-input.js';
import { requireModelGrant } from './broker.js';
import { jsonInit, linkAnswer, linkExchange, payThroughLink } from './broker-link.js';
import { PAGE } from '../services/broker-ids.js';

const FAMILY = 'claude-agents';
const AGENT_ID = /^agent_[A-Za-z0-9]{1,100}$/;
const ENVIRONMENT_ID = /^env_[A-Za-z0-9]{1,100}$/;
const SESSION_ID = /^sesn_[A-Za-z0-9]{1,100}$/;
// Events a session may start with (Managed Agents accepts no other kinds in initial_events).
const START_EVENTS = ['user.message', 'user.define_outcome'];
// Members that would hand the agent credentials, files or a different configuration: off until a
// grant can name them (VX10 hygiene, as tools are on /claude/messages).
const FORBIDDEN = ['vault_ids', 'resources'];

const SESSION_MEMBERS = ['agent', 'environment_id', 'title', 'initial_events', 'budget', 'metadata'];

/** The agent a request names, as { id, type?, version? }: an id, or an object without overrides. */
function cleanAgent(value) {
  const named = typeof value === 'string';
  const agent = named ? { id: value } : value;
  assert(isObject(agent) && AGENT_ID.test(agent.id ?? '') && (named || agent.type === 'agent') && Object.keys(agent).every(k => ['type', 'id', 'version'].includes(k)) && (agent.version === undefined || Number.isSafeInteger(agent.version)),
    'invalid_agent', 'agent must be an agent id (agent_…) or { type: "agent", id, version? }; per-session overrides are not forwarded');
  return agent;
}

const isTitle = title => typeof title === 'string' && title.length <= 200;
const isStartEvents = events => Array.isArray(events) && events.length <= 50 && events.every(e => isObject(e) && START_EVENTS.includes(e.type));
const isBudget = budget => isObject(budget) && budget.type === 'limit' && /^[1-9]\d{0,9}$/.test(budget.max_list_cost?.amount ?? '') && budget.max_list_cost.currency === 'USD';
const isMetadata = metadata => isObject(metadata) && Object.keys(metadata).length <= 8 && Object.values(metadata).every(v => typeof v === 'string' && v.length <= 512);

/**
 * Check a session request: { agent, environment_id, title?, initial_events?, budget?, metadata?,
 * link? }. `agent` is an id or { type: "agent", id, version? }: never agent_with_overrides, which
 * could change the agent's model, tools or MCP servers for this session.
 */
export function cleanSessionRequest(input) {
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, ...body } = input;
  const agent = cleanAgent(body.agent);
  assert(typeof body.environment_id === 'string' && ENVIRONMENT_ID.test(body.environment_id), 'invalid_environment', 'environment_id must be an environment id (env_…)');
  const forbidden = FORBIDDEN.filter(k => body[k] !== undefined);
  assert(!forbidden.length, 'resources_not_allowed', `The broker does not forward ${forbidden.join(', ')} yet: vaults and mounted resources are off until a grant can allow them`, 400, { members: forbidden });
  const unknown = Object.keys(body).filter(k => !SESSION_MEMBERS.includes(k));
  assert(!unknown.length, 'invalid_request', `Unknown members: ${unknown.join(', ')}`);
  assert(body.title === undefined || isTitle(body.title), 'invalid_request', 'title must be at most 200 characters');
  assert(body.initial_events === undefined || isStartEvents(body.initial_events), 'invalid_events', 'initial_events must be at most 50 user.message or user.define_outcome events');
  assert(body.budget === undefined || isBudget(body.budget), 'invalid_budget', 'budget must be { type: "limit", max_list_cost: { amount: "<cents>", currency: "USD" } }');
  assert(body.metadata === undefined || isMetadata(body.metadata), 'invalid_request', 'metadata must be at most 8 string values');
  checkLink(link);
  return { agentId: agent.id, link, body };
}

/**
 * POST /api/v1/claude/sessions (task B17 VX10 sessions adapter; AN §13.1): start a session of
 * one of the user's own Managed Agents through their Anthropic link. Needs models:invoke; a device
 * grant names the agents it may start as resources (claude-agents/agent_…). The answer is
 * Anthropic's session object; DBA remembers which link and agent made it (nothing of its content)
 * so retrieving it and its events uses the same link and grant. Charges broker_fee.
 */
export async function brokerSessionCreate(route, request, env, auth) {
  const { agentId, link, body } = cleanSessionRequest(await readBrokerJson(request));
  const cap = requireModelGrant(auth, FAMILY, agentId, { link });
  const { paid, spec } = await payThroughLink(env, auth, { family: FAMILY, link, cap });
  const answer = await linkAnswer(await linkExchange(env, auth, paid, spec.url(paid), jsonInit('POST', spec.headers(paid.access_token, request), body)));
  if (!answer.ok) return answer;
  let id;
  try { id = (await answer.clone().json())?.id; } catch { id = undefined; }
  if (typeof id === 'string' && SESSION_ID.test(id)) {
    try { await rpc(env.ACCOUNTS, auth.account, 'broker-response-save', { id, family: FAMILY, link: paid.link, model: agentId }); }
    catch { answer.headers.set('DBA-Session', 'not-remembered'); }
  }
  return answer;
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
  const cap = requireModelGrant(auth, FAMILY, made.model, { link: made.link });
  const { paid, spec } = await payThroughLink(env, auth, { family: FAMILY, link: made.link, cap });
  const url = `${spec.followUp(paid, id)}${events ? `/events${query}` : ''}`;
  return linkAnswer(await linkExchange(env, auth, paid, url, { method: 'GET', headers: spec.headers(paid.access_token, request) }));
}

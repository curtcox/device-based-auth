import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { canAccess } from '../auth/scopes.js';
import { evaluateGrants, toolAllowedByGrant } from '../../packages/verify/src/index.js';
import { BROKER_MAX_BODY, BROKER_SCOPE, FAMILIES, RESPONSE_ID, brokerResource, cleanBrokerRequest, vendorError, vendorUserId } from '../services/broker.js';
import { isServerTool, parseAllowedServerTools } from '../services/broker-tools.js';

const VENDOR_TIMEOUT_MS = 10 * 60_000;

export async function recordLinkResult(env, auth, paid, response) {
  const status = response.status;
  if (![401, 403, 429].includes(status) && !(response.ok && paid.vendor_limited_until)) return paid;
  const retry = response.headers.get('Retry-After');
  const seconds = retry && /^\d{1,10}$/.test(retry) ? Number(retry) : retry ? Math.ceil((Date.parse(retry) - Date.now()) / 1000) : 60;
  try {
    const event = await rpc(env.ACCOUNTS, auth.account, 'broker-link-result', { id: paid.link, token_epoch: paid.token_epoch, status, retry_after_s: Number.isFinite(seconds) ? seconds : 60 });
    if (!event.cost_microdollars) return paid;
    return { ...paid, cost_microdollars: paid.cost_microdollars + event.cost_microdollars, event_cost_microdollars: (paid.event_cost_microdollars || 0) + event.cost_microdollars, balance_microdollars: event.balance_microdollars };
  } catch { return paid; } // Observing a link must never hide the vendor's response.
}

const AVAILABLE_PAYERS = ['link'];

/**
 * Who may call which model. The scope models:invoke (a dashboard session, an API key or
 * connected app holding it, or a device grant for dba:models:invoke with no resources) reaches
 * every model. A device grant whose resources name models (e.g. "claude/claude-haiku-*") reaches
 * only those: the route is declared AUTHENTICATED because its access depends on the request's
 * model, which the router's scope check does not see.
 *
 * Returns the device credential's monthly cap / link constraints for the broker, or null. All
 * caveats (output tokens, payers, links, monthly spend) must be satisfied together by one
 * complete matching grant; when several matching grants allow the call, the most generous spend
 * cap applies (and one without a cap means none).
 */
export function requireModelGrant(auth, family, model, maxOutputTokens, link, tools = [], allowedServerTools = []) {
  const modelGrants = auth.device?.dba ? deviceGrants(auth, `dba:${BROKER_SCOPE}`, brokerResource(family, model)) : [];
  const sessionGrants = auth.device?.dba ? deviceGrants(auth, 'dba:session') : [];
  const sessionSet = new Set(sessionGrants);
  let usable = modelGrants.concat(sessionGrants);
  if (!canAccess(auth, BROKER_SCOPE)) {
    assert(auth.device?.dba, 'insufficient_scope', `Credential does not allow this operation (scope ${BROKER_SCOPE})`, 403);
    assert(usable.length, 'model_not_granted', `This credential may not call ${brokerResource(family, model)}; its grant's resources name the models it may use`, 403);
  }
  if (usable.length && maxOutputTokens !== undefined) {
    usable = usable.filter(grant => grant.limits?.max_output_tokens === undefined || maxOutputTokens <= grant.limits.max_output_tokens);
    assert(usable.length, 'output_limit_exceeded', 'The requested output tokens exceed every matching grant\'s limits.max_output_tokens', 403);
  }
  if (usable.length) {
    usable = usable.filter(grant => grant.limits?.payers === undefined || grant.limits.payers.some(p => AVAILABLE_PAYERS.includes(p)));
    assert(usable.length, 'payer_not_granted', 'None of this credential\'s matching grants allow an available payer (only provider links are currently offered)', 403, { available_payers: AVAILABLE_PAYERS });
  }
  if (usable.length && link !== undefined) {
    usable = usable.filter(grant => grant.limits?.links === undefined || grant.limits.links.includes(link));
    assert(usable.length, 'link_not_granted', 'This credential may not use that provider link; its matching grant restricts limits.links', 403);
  }
  if (tools.length) {
    if (usable.length) {
      usable = usable.filter(grant => {
        if (grant.limits?.tools !== undefined) return tools.every(t => toolAllowedByGrant(grant.limits.tools, t));
        if (sessionSet.has(grant)) return tools.every(t => !isServerTool(t) || allowedServerTools.includes(t));
        return false;
      });
      assert(usable.length, 'tools_not_granted', 'None of this credential\'s matching grants allow the requested tools (grant limits.tools explicitly)', 403, { tools });
    } else {
      const blocked = tools.filter(t => isServerTool(t) && !allowedServerTools.includes(t));
      assert(!blocked.length, 'tools_not_granted', 'Server-side model tools are off by default; send DBA-Allow-Server-Tools naming the server tools to opt in, or use a device grant with limits.tools', 403, { tools: blocked });
    }
  }
  if (!usable.length) return null;
  if (link === undefined && usable.some(grant => grant.limits?.links !== undefined)) {
    return {
      cid: auth.device.payload.cid,
      grants: usable.map(grant => ({
        links: grant.limits?.links ?? null,
        limit_microdollars: grant.limits?.spend_usd_per_month !== undefined ? Math.round(grant.limits.spend_usd_per_month * 1e6) : null
      }))
    };
  }
  if (usable.some(grant => grant.limits?.spend_usd_per_month === undefined)) return null;
  return { cid: auth.device.payload.cid, limit_microdollars: Math.round(Math.max(...usable.map(grant => grant.limits.spend_usd_per_month)) * 1e6) };
}

/** The credential's grants that allow `action` now with nothing left to check online. */
function deviceGrants(auth, action, resource) {
  const grants = auth.device.payload.grants;
  const result = evaluateGrants(grants, { now: Math.floor(Date.now() / 1000), action, ...(resource ? { resource } : {}), location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation });
  return result.results.flatMap((r, i) => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy ? [grants[i]] : []);
}

/**
 * POST /api/v1/claude/messages and /api/v1/openai/responses (STATUS B17 VX10; AN7, OA7, MS11,
 * GO13 link parts): a model family's own API through one of the account's provider links. The body is Anthropic's, plus an optional `link`; the
 * answer is Anthropic's, streamed through when `stream` is true, with the payer and DBA's fee in
 * DBA-* headers. Refusals before the vendor is called cost nothing; once the fee is charged it
 * stands, whatever the vendor answers (as gateway_call).
 */
export async function brokerCall(route, request, env, auth) {
  const family = route.family;
  const text = await readText(request, BROKER_MAX_BODY);
  let input;
  try { input = JSON.parse(text); } catch { assert(false, 'invalid_json', 'The body is not valid JSON'); }
  const { model, link, body, tools } = cleanBrokerRequest(family, input);
  const allowedServerTools = parseAllowedServerTools(request);
  const cap = requireModelGrant(auth, family, model, FAMILIES[family].maxTokens(body), link, tools, allowedServerTools);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[family].routes[paid.provider];
  const prepare = FAMILIES[family].prepare;
  const sent = prepare ? prepare(body, { safetyIdentifier: await vendorUserId(env.TOKEN_SIGNING_KEY, FAMILIES[family].vendor, auth.account) }) : body;
  let response;
  try {
    response = await vendorFetch(env)(spec.url(paid, sent), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS), headers: { ...spec.headers(paid.access_token, request), 'Content-Type': 'application/json' }, body: JSON.stringify(spec.body(sent)) });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store' };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, (await response.text()).slice(0, 8192));
    return new Response(JSON.stringify(error.body), { status: error.status, headers: { ...dba, 'Content-Type': 'application/json' } });
  }
  if (sent.background) return rememberBackground(env, auth, { family, link: paid.link, model }, response, dba);
  return new Response(response.body, { status: response.status, headers: { ...dba, 'Content-Type': response.headers.get('Content-Type') || 'application/json' } });
}

/**
 * A background response is the vendor's to keep until it is deleted: DBA remembers which link and
 * model made it (nothing of its content), so the follow-up routes use the same link and grant.
 * Remembering failing does not hide the answer: the caller still gets the vendor's id.
 */
async function rememberBackground(env, auth, made, response, dba) {
  const text = await response.text();
  let id;
  try { id = JSON.parse(text)?.id; } catch { id = undefined; }
  if (typeof id === 'string' && RESPONSE_ID.test(id)) {
    try { await rpc(env.ACCOUNTS, auth.account, 'broker-response-save', { id, ...made }); }
    catch { dba['DBA-Background'] = 'not-remembered'; }
  }
  return new Response(text, { status: response.status, headers: { ...dba, 'Content-Type': 'application/json' } });
}

/**
 * Resuming a background response as a stream (OpenAI: GET …?stream=true&starting_after=N replays
 * its events after sequence number N). Only these two parameters are forwarded; checked before
 * anything is charged.
 */
function resumeQuery(params) {
  const keys = [...params.keys()];
  assert(keys.every(k => k === 'stream' || k === 'starting_after'), 'invalid_request', 'Only stream=true and starting_after=<sequence number> are allowed here');
  if (!params.has('stream')) { assert(!params.has('starting_after'), 'invalid_request', 'starting_after needs stream=true'); return ''; }
  assert(params.get('stream') === 'true', 'invalid_request', 'stream must be true');
  const after = params.get('starting_after');
  assert(after === null || /^\d{1,9}$/.test(after), 'invalid_request', 'starting_after must be a sequence number');
  return `?stream=true${after === null ? '' : `&starting_after=${after}`}`;
}

const FOLLOW_UPS = { GET: { method: 'GET', suffix: '' }, POST: { method: 'POST', suffix: '/cancel' }, DELETE: { method: 'DELETE', suffix: '' } };

/**
 * GET /api/v1/openai/responses/:id, POST …/:id/cancel and DELETE …/:id (STATUS B17 VX10): a
 * background response made through the broker, through the link that made it and under the same
 * model grant; each call is one broker_fee. Deleting it at the vendor also forgets it here.
 */
export async function brokerFollowUp(route, request, env, auth) {
  const id = route.params.id;
  assert(RESPONSE_ID.test(id), 'invalid_response_id', 'id must be a background response id (resp_…)');
  const query = route.method === 'GET' ? resumeQuery(new URL(request.url).searchParams) : '';
  const made = await rpc(env.ACCOUNTS, auth.account, 'broker-response-get', { id });
  const cap = requireModelGrant(auth, made.family, made.model, undefined, made.link);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: made.family, link: made.link, price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  const spec = FAMILIES[made.family].routes[paid.provider];
  const step = FOLLOW_UPS[route.method];
  let response;
  try {
    response = await vendorFetch(env)(spec.followUp(paid, id) + step.suffix + query, { method: step.method, redirect: 'manual', signal: AbortSignal.timeout(60_000), headers: spec.headers(paid.access_token, request) });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  paid = await recordLinkResult(env, auth, paid, response);
  const dba = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (paid.event_cost_microdollars) dba['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  if (response.ok && query) dba['Content-Type'] = response.headers.get('Content-Type') || 'text/event-stream';
  if (route.method === 'DELETE' && (response.ok || response.status === 404)) await rpc(env.ACCOUNTS, auth.account, 'broker-response-forget', { id });
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, (await response.text()).slice(0, 8192));
    return new Response(JSON.stringify(error.body), { status: error.status, headers: dba });
  }
  return new Response(response.body, { status: response.status, headers: dba });
}

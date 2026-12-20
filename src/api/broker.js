import { assert, readText, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { canAccess } from '../auth/scopes.js';
import { evaluateGrants, toolAllowedByGrant } from '../../packages/verify/src/index.js';
import { BROKER_MAX_BODY, BROKER_SCOPE, FAMILIES, PAYERS, RESPONSE_ID, brokerResource, cleanBrokerRequest, vendorError, vendorUserId } from '../services/broker.js';
import { screenOperatorCall } from '../services/operator-moderation.js';
import { meterStream, operatorBody, operatorCharge, operatorCheck, operatorHold, operatorPromptTokens, operatorToken, usageOfJson } from '../services/broker-operator.js';
import {
  checkLinkedBillingConnection, classifyLinkedBillingError,
  linkedBillingBody, linkedBillingHeaders, linkedBillingOffered
} from '../services/claude-linked-billing.js';
import { isServerTool, parseAllowedServerTools } from '../services/broker-tools.js';
import { MINUTE } from '../utils/time.js';

const VENDOR_TIMEOUT_MS = 10 * MINUTE;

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

/** Does a grant allow this payer? A grant without limits.payers allows only links. */
const grantAllowsPayer = (grant, payer) => grant.limits?.payers === undefined ? payer === 'link' : grant.limits.payers.includes(payer);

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
export function requireModelGrant(auth, family, model, maxOutputTokens, link, tools = [], allowedServerTools = [], payer = 'link') {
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
    usable = usable.filter(grant => grantAllowsPayer(grant, payer));
    assert(usable.length, 'payer_not_granted',
      payer === 'balance' ? 'None of this credential\'s matching grants list balance in limits.payers, so it may not make operator-paid calls'
        : payer === 'linked' ? 'None of this credential\'s matching grants list linked in limits.payers, so it may not use Claude Linked billing'
          : 'None of this credential\'s matching grants allow paying through a provider link (limits.payers)', 403, { payer });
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
  if (payer === 'link' && link === undefined && usable.some(grant => grant.limits?.links !== undefined)) {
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
 * POST /api/v1/claude/messages, /api/v1/openai/responses and /api/v1/gemini/generate (task B17 VX10; AN7, OA7, MS11,
 * GO13 link parts): a model family's own API through one of the account's provider links, or
 * operator-paid from the balance (`payer: "balance"`, or a device grant whose limits.payers lists
 * it). The body is the vendor's, plus optional `link` and `payer`; the answer is the vendor's,
 * streamed through when `stream` is true, with the payer and DBA's charges in DBA-* headers.
 * Refusals before the vendor is called cost nothing; once the fee is charged it stands, whatever
 * the vendor answers (as gateway_call).
 */
export async function brokerCall(route, request, env, auth) {
  const family = route.family;
  const text = await readText(request, BROKER_MAX_BODY);
  let input;
  try { input = JSON.parse(text); } catch { assert(false, 'invalid_json', 'The body is not valid JSON'); }
  const call = cleanBrokerRequest(family, input);
  const order = call.payer ? [call.payer] : call.link !== undefined ? ['link'] : grantedPayerOrder(auth, family, call.model);
  const explicit = Boolean(call.payer);
  for (const [i, payer] of order.entries()) {
    try {
      if (payer === 'balance') return await operatorCall(family, call, request, env, auth);
      if (payer === 'linked') return await linkedCall(family, call, request, env, auth, { explicit, hasFallback: i < order.length - 1 });
      return await linkCall(family, call, request, env, auth);
    } catch (error) {
      // A grant's limits.payers is an order of preference: with no live link/linked connection to
      // pay, the next listed payer is tried (never a payer the grant does not list, so never a
      // silent balance).
      if (!(error instanceof ApiError) || error.code !== 'no_payer' || i === order.length - 1) throw error;
    }
  }
  assert(false, 'payer_not_granted', 'No payer is allowed for this call', 403);
}

/**
 * The payers a device credential's matching grants list, in their order (the first grant listing
 * any decides; a grant listing none means links only). Others pay through links unless the call
 * names `payer`.
 */
function grantedPayerOrder(auth, family, model) {
  if (!auth.device?.dba) return ['link'];
  const listed = deviceGrants(auth, `dba:${BROKER_SCOPE}`, brokerResource(family, model)).find(g => Array.isArray(g.limits?.payers))?.limits.payers;
  const order = (listed ?? ['link']).filter(p => PAYERS.includes(p));
  return order.length ? order : ['link'];
}

/** A Claude Messages call billed through the account's Linked billing connection (AN7, flag anthropic_linked_billing). */
async function linkedCall(family, { model, body, tools }, request, env, auth, { explicit, hasFallback }) {
  if (family !== 'claude') {
    if (hasFallback && !explicit) assert(false, 'no_payer', 'Linked billing only serves Claude Messages calls', 402, { payers_tried: ['linked'] });
    assert(false, 'invalid_payer', 'Linked billing (payer linked) is only available for Claude Messages calls');
  }
  // AN7 §11.1: billable code execution cannot be billed through Linked billing.
  assert(!tools.includes('code_execution'), 'tool_not_allowed_linked_billing', 'Billable code execution cannot be billed through Claude Linked billing; use an Anthropic workload link or balance instead', 400);
  const allowedServerTools = parseAllowedServerTools(request);
  const cap = requireModelGrant(auth, family, model, FAMILIES[family].maxTokens(body), undefined, tools, allowedServerTools, 'linked');
  if (!linkedBillingOffered(env)) {
    if (hasFallback && !explicit) assert(false, 'no_payer', 'Claude Linked billing is not enabled on this server', 402, { payers_tried: ['linked'] });
    assert(false, 'payer_not_available', 'Claude Linked billing is not enabled on this server (flag anthropic_linked_billing)', 409, { payer: 'linked' });
  }
  let paid;
  try {
    paid = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-charge', { price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
  } catch (error) {
    // When limits.payers falls through (e.g. ["linked", "link"]) and the account requires ZDR/HIPAA,
    // let the next listed payer (an Anthropic workload link) handle it; explicit payer: "linked" refuses 409.
    if (error instanceof ApiError && error.code === 'zdr_requires_link' && hasFallback && !explicit) {
      assert(false, 'no_payer', error.message, 402, { payers_tried: ['linked'], reason: 'zdr_requires_link' });
    }
    throw error;
  }
  if (paid.needs_recheck) {
    // AN7 §11.1: re-check connection health before the first call after a refusal.
    const checked = await checkLinkedBillingConnection(env, { userProfileId: paid.user_profile_id, connectionId: paid.connection_id });
    if (checked.ok) {
      await rpc(env.ACCOUNTS, auth.account, 'claude-linked-result', { status: 'live' });
      paid = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-charge', { price: price('broker_fee'), ...(cap ? { credential_cap: cap } : {}) });
    } else {
      if (!checked.transient) {
        await rpc(env.ACCOUNTS, auth.account, 'claude-linked-result', { status: 'needs_attention', code: checked.code, message: checked.message, event_kind: 'link_failed' }).catch(() => null);
      }
      assert(false, 'no_payer', checked.message || 'Claude Linked billing needs attention; reconnect your Claude organization on the Sites page', 402, { payers_tried: ['linked'], reason: checked.code });
    }
  }
  const operator = await operatorToken(env, 'claude');
  let response;
  try {
    response = await vendorFetch(env)('https://api.anthropic.com/v1/messages', {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS),
      headers: linkedBillingHeaders(operator.access_token, paid.user_profile_id, request),
      body: JSON.stringify(linkedBillingBody(body))
    });
  } catch {
    assert(false, 'anthropic_unreachable', 'anthropic could not be reached', 502);
  }
  const dba = { 'DBA-Payer': 'linked', 'DBA-Linked-Billing': paid.connection_id, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store' };
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  if (!response.ok) {
    const raw = (await response.text()).slice(0, 8192);
    const classified = classifyLinkedBillingError(response.status, raw);
    if (classified) {
      const updated = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-result', { status: 'needs_attention', code: classified.code, message: classified.message, event_kind: classified.event_kind }).catch(() => null);
      if (updated?.event_cost_microdollars) {
        dba['DBA-Cost-Microdollars'] = String(paid.cost_microdollars + updated.event_cost_microdollars);
        dba['DBA-Event-Cost-Microdollars'] = String(updated.event_cost_microdollars);
      }
    }
    const error = vendorError('anthropic', response.status, raw);
    return new Response(JSON.stringify(error.body), { status: error.status, headers: { ...dba, 'Content-Type': 'application/json' } });
  }
  return new Response(response.body, { status: response.status, headers: { ...dba, 'Content-Type': response.headers.get('Content-Type') || 'application/json' } });
}

/** A call paid through one of the account's provider links (wave 1). */
async function linkCall(family, { model, link, body, tools }, request, env, auth) {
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
 * An operator-paid call (payer `balance`, services/broker-operator.js): broker_fee plus a hold of
 * the most the call can cost, the vendor called through the operator's own organization, then the
 * reported usage charged and the rest released. A non-streamed answer carries its whole cost in
 * DBA-Cost-Microdollars; a stream carries the fee and the hold, and is settled when it ends.
 */
async function operatorCall(family, { model, body, tools }, request, env, auth) {
  assert(!body.background, 'invalid_payer', 'Background responses are paid through your own link only (the vendor keeps them in its organization)');
  const maxTokens = FAMILIES[family].maxTokens(body);
  const cap = requireModelGrant(auth, family, model, maxTokens, undefined, tools, [], 'balance');
  const media = operatorCheck(env, family, model, body);
  const operator = await operatorToken(env, family);
  const spec = FAMILIES[family].routes[operator.provider];
  // Media bytes do not bound their tokens: such a call is held by the vendor's own count, and pays
  // operator_media with the fee for the count (and, for OpenAI, each image's moderation).
  const counted = media ? await operatorPromptTokens(env, family, model, body, operator, spec.headers(operator.access_token, request)) : undefined;
  const hold = operatorHold(env, family, model, body, maxTokens, counted);
  const fee = price('broker_fee') + (media ? price('operator_media') : 0);
  const held = await rpc(env.ACCOUNTS, auth.account, 'broker-hold', { family, model, fee, hold, ...(cap ? { credential_cap: cap } : {}) });
  const settle = async raw => {
    const priced = raw === undefined ? null : operatorCharge(family, model, raw);
    return rpc(env.ACCOUNTS, auth.account, 'broker-settle', { hold_id: held.hold_id, amount: priced ? priced.amount : hold, ...(priced ? { usage: priced.usage } : {}) });
  };
  const dba = { 'DBA-Payer': 'balance', 'Cache-Control': 'no-store' };
  if (family === 'openai') {
    // Screened before it runs in the operator's organization (§11.3); the fee stands either way.
    let refused;
    try { refused = await screenOperatorCall(env, body, operator.access_token); }
    catch (error) { await rpc(env.ACCOUNTS, auth.account, 'broker-settle', { hold_id: held.hold_id, amount: 0 }).catch(() => null); throw error; }
    if (refused.length) {
      const done = await rpc(env.ACCOUNTS, auth.account, 'broker-settle', { hold_id: held.hold_id, amount: 0 });
      const error = { error: `OpenAI's moderation flagged this request (${refused.join(', ')}), so it was not sent as an operator-paid call`, code: 'content_flagged', categories: refused };
      return new Response(JSON.stringify(error), { status: 400, headers: { ...dba, 'DBA-Cost-Microdollars': String(held.cost_microdollars + done.cost_microdollars), 'Content-Type': 'application/json' } });
    }
  }
  // The vendor sees a stable per-account id it cannot link to other vendors or reverse (VX10 hygiene).
  const sent = operatorBody(family, body, await vendorUserId(env.TOKEN_SIGNING_KEY, FAMILIES[family].vendor, auth.account));
  let response;
  try {
    response = await vendorFetch(env)(spec.url({ target: operator.target }, sent), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS), headers: { ...spec.headers(operator.access_token, request), 'Content-Type': 'application/json' }, body: JSON.stringify(spec.body(sent)) });
  } catch (error) {
    // A call that timed out may have run at the vendor: charged the hold. One never sent: released.
    const timedOut = error?.name === 'TimeoutError';
    await rpc(env.ACCOUNTS, auth.account, 'broker-settle', { hold_id: held.hold_id, amount: timedOut ? hold : 0 }).catch(() => null);
    assert(false, `${operator.provider}_unreachable`, `${operator.provider} could not be reached${timedOut ? '; the hold was charged because the call may have run' : ''}`, 502);
  }
  if (response.status === 429 && response.headers.has('Retry-After')) dba['Retry-After'] = response.headers.get('Retry-After');
  if (!response.ok) {
    // The vendor refused the call before running it: nothing beyond the fee.
    const done = await rpc(env.ACCOUNTS, auth.account, 'broker-settle', { hold_id: held.hold_id, amount: 0 });
    const error = vendorError(operator.provider, response.status, (await response.text()).slice(0, 8192));
    // The operator's own organization failing is not the caller's request.
    const status = response.status === 401 || response.status === 403 || response.status === 429 ? 503 : error.status;
    return new Response(JSON.stringify(error.body), { status, headers: { ...dba, 'DBA-Cost-Microdollars': String(held.cost_microdollars + done.cost_microdollars), 'Content-Type': 'application/json' } });
  }
  if (body.stream) {
    const metered = meterStream(family, response.body, raw => settle(raw).catch(() => null));
    return new Response(metered, { status: response.status, headers: { ...dba, 'DBA-Cost-Microdollars': String(held.cost_microdollars), 'DBA-Hold-Microdollars': String(hold), 'Content-Type': response.headers.get('Content-Type') || 'text/event-stream' } });
  }
  const answer = await response.text();
  const done = await settle(usageOfJson(family, answer));
  return new Response(answer, { status: response.status, headers: { ...dba, 'DBA-Cost-Microdollars': String(held.cost_microdollars + done.cost_microdollars), 'DBA-Token-Cost-Microdollars': String(done.cost_microdollars), 'Content-Type': response.headers.get('Content-Type') || 'application/json' } });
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
 * GET /api/v1/openai/responses/:id, POST …/:id/cancel and DELETE …/:id (task B17 VX10): a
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
    response = await vendorFetch(env)(spec.followUp(paid, id) + step.suffix + query, { method: step.method, redirect: 'manual', signal: AbortSignal.timeout(MINUTE), headers: spec.headers(paid.access_token, request) });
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

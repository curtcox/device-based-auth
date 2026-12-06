/**
 * OpenAI webhook endpoint registration by API through an OpenAI link (STATUS B17 VX4(b), B14 OA9
 * §12.1): lists, registers (`POST /v1/webhook_endpoints`) and deletes OpenAI project webhook
 * endpoints without storing an OpenAI API key. When `subetha` is supplied on create, DBA forwards
 * the returned Standard Webhooks signing secret (`whsec_…`) straight to SubEtha write-only and
 * never returns it in the HTTP response; otherwise it returns the secret once with `no-store`.
 *
 * Gated behind `openai_wif` (custom issuers need OpenAI support, D29).
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { flagEnabled } from '../providers/registry.js';
import { FAMILIES, vendorError } from '../services/broker.js';
import { recordLinkResult } from './broker.js';

const LINK_ID = /^lnk_[0-9A-Z]{16}$/;
const ENDPOINT_ID = /^[A-Za-z0-9_-]{4,120}$/;
const EVENT_NAME = /^[a-z][a-z0-9_.*-]{1,80}$/;
const MAX_EVENTS = 30;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function cleanUrl(raw, env, label, subethaOnly = false) {
  assert(typeof raw === 'string' && raw.length >= 8 && raw.length <= 2048, 'invalid_url', `${label} must be a valid URL`);
  let url;
  try { url = new URL(raw); } catch { assert(false, 'invalid_url', `${label} must be a valid URL`); }
  const isLocal = env.ENVIRONMENT === 'local' && url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname);
  assert(url.protocol === 'https:' || isLocal, 'invalid_url', `${label} must use https`);
  assert(!url.username && !url.password && !url.hash, 'invalid_url', `${label} must not contain credentials or a fragment`);
  if (subethaOnly) {
    const allowedHost = url.hostname === 'subetha.us' || url.hostname === 'staging.subetha.us' || isLocal;
    assert(allowedHost && url.pathname.startsWith('/v1/ingest-sources/'), 'invalid_url', `${label} must be a SubEtha /v1/ingest-sources/ endpoint`);
  }
  return url.toString();
}

/** Validate POST /api/v1/openai/webhooks body. */
export function cleanOpenaiWebhookCreate(input, env) {
  assert(input && typeof input === 'object' && !Array.isArray(input), 'invalid_request', 'The body must be a JSON object');
  const { link, name, url, events, subetha, ...rest } = input;
  const extra = Object.keys(rest);
  assert(!extra.length, 'invalid_request', `Unknown members: ${extra.join(', ')}`);
  assert(link === undefined || (typeof link === 'string' && LINK_ID.test(link)), 'invalid_link', 'link must be a link id (lnk_…)');
  const cleanName = String(name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  assert(cleanName.length >= 1 && cleanName.length <= 120, 'invalid_name', 'name must be 1–120 characters');
  const cleanEndpointUrl = cleanUrl(url, env, 'url');
  assert(Array.isArray(events) && events.length >= 1 && events.length <= MAX_EVENTS, 'invalid_events', `events must list 1–${MAX_EVENTS} OpenAI event types`);
  const uniqueEvents = [...new Set(events)];
  assert(uniqueEvents.every(e => typeof e === 'string' && EVENT_NAME.test(e)), 'invalid_events', 'events entries must be valid OpenAI event type names (e.g. response.completed)');
  let cleanSubetha = null;
  if (subetha !== undefined && subetha !== null) {
    assert(typeof subetha === 'object' && !Array.isArray(subetha), 'invalid_request', 'subetha must be an object');
    const subExtra = Object.keys(subetha).filter(k => k !== 'secret_url' && k !== 'authorization');
    assert(!subExtra.length, 'invalid_request', `Unknown subetha members: ${subExtra.join(', ')}`);
    const secretUrl = cleanUrl(subetha.secret_url, env, 'subetha.secret_url', true);
    const authorization = typeof subetha.authorization === 'string' ? subetha.authorization.trim() : '';
    assert(authorization.length >= 8 && authorization.length <= 4096 && !/[\r\n]/.test(authorization), 'invalid_request', 'subetha.authorization is required');
    cleanSubetha = { secret_url: secretUrl, authorization };
  }
  return { link, name: cleanName, url: cleanEndpointUrl, events: uniqueEvents, subetha: cleanSubetha };
}

function dbaHeaders(paid, response) {
  const headers = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store', 'Content-Type': 'application/json' };
  if (paid.event_cost_microdollars) headers['DBA-Event-Cost-Microdollars'] = String(paid.event_cost_microdollars);
  if (response.status === 429 && response.headers.has('Retry-After')) headers['Retry-After'] = response.headers.get('Retry-After');
  return headers;
}

async function vendorCall(env, url, init) {
  try {
    return await vendorFetch(env)(url, { redirect: 'manual', signal: AbortSignal.timeout(30_000), ...init });
  } catch {
    assert(false, 'openai_unreachable', 'openai could not be reached', 502);
  }
}

/**
 * GET|POST /api/v1/openai/webhooks and DELETE /api/v1/openai/webhooks/:id (STATUS B17 VX4(b),
 * B14 OA9 §12.1): manage OpenAI project webhook endpoints through a live OpenAI link.
 */
export async function openaiWebhooks(route, request, env, auth) {
  assert(flagEnabled(env, 'openai_wif'), 'provider_not_available', 'OpenAI links are not enabled yet (flag openai_wif)', 503);
  const spec = FAMILIES['openai-webhooks'].routes.openai;
  const search = new URL(request.url).searchParams;

  if (request.method === 'GET') {
    const link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: 'openai-webhooks', link, price: price('broker_fee') });
    const response = await vendorCall(env, spec.url(paid), { method: 'GET', headers: spec.headers(paid.access_token) });
    paid = await recordLinkResult(env, auth, paid, response);
    const headers = dbaHeaders(paid, response);
    const text = await response.text();
    if (!response.ok) {
      const err = vendorError('openai', response.status, text.slice(0, 8192));
      return new Response(JSON.stringify(err.body), { status: err.status, headers });
    }
    const parsed = JSON.parse(text || '{}');
    const items = (Array.isArray(parsed.data) ? parsed.data : []).map(({ secret: _s, ...item }) => item);
    return new Response(JSON.stringify({ items, link: paid.link, cost_microdollars: paid.cost_microdollars }), { status: 200, headers });
  }

  if (request.method === 'DELETE') {
    requireRecentSignIn(auth, 'delete an OpenAI webhook endpoint');
    const id = route.params.id;
    assert(ENDPOINT_ID.test(id ?? ''), 'not_found', 'OpenAI webhook endpoint not found', 404);
    const link = search.get('link') ?? undefined;
    assert(link === undefined || LINK_ID.test(link), 'invalid_link', 'link must be a link id (lnk_…)');
    let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: 'openai-webhooks', link, price: price('broker_fee') });
    const response = await vendorCall(env, `${spec.url(paid)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: spec.headers(paid.access_token) });
    paid = await recordLinkResult(env, auth, paid, response);
    const headers = dbaHeaders(paid, response);
    const text = await response.text();
    if (!response.ok) {
      const err = vendorError('openai', response.status, text.slice(0, 8192));
      return new Response(JSON.stringify(err.body), { status: err.status, headers });
    }
    return new Response(JSON.stringify({ id, deleted: true, link: paid.link, cost_microdollars: paid.cost_microdollars }), { status: 200, headers });
  }

  // POST: create a webhook endpoint in the user's OpenAI project.
  requireRecentSignIn(auth, 'register an OpenAI webhook endpoint');
  const body = cleanOpenaiWebhookCreate(await readJson(request, 16_384), env);
  let paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family: 'openai-webhooks', link: body.link, price: price('trust_change') });
  const response = await vendorCall(env, spec.url(paid), {
    method: 'POST',
    headers: { ...spec.headers(paid.access_token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: body.name, url: body.url, events: body.events })
  });
  paid = await recordLinkResult(env, auth, paid, response);
  const headers = dbaHeaders(paid, response);
  const text = await response.text();
  if (!response.ok) {
    const err = vendorError('openai', response.status, text.slice(0, 8192));
    return new Response(JSON.stringify(err.body), { status: err.status, headers });
  }
  const created = JSON.parse(text || '{}');
  const { secret, ...safeEndpoint } = created;
  if (body.subetha) {
    assert(typeof secret === 'string' && secret.length > 0, 'openai_missing_secret', 'OpenAI did not return a webhook signing secret', 502);
    let delivered = false;
    try {
      const subRes = await (env.SUBETHA_FETCH || vendorFetch(env))(body.subetha.secret_url, {
        method: 'PATCH', redirect: 'manual', signal: AbortSignal.timeout(15_000),
        headers: { Authorization: body.subetha.authorization, 'Content-Type': 'application/json' },
        body: JSON.stringify({ secret })
      });
      delivered = subRes.ok;
    } catch { delivered = false; }
    if (!delivered) {
      // Best-effort rollback at OpenAI so no orphaned endpoint with an undelivered secret remains.
      if (created.id && ENDPOINT_ID.test(String(created.id))) {
        await vendorFetch(env)(`${spec.url(paid)}/${encodeURIComponent(created.id)}`, { method: 'DELETE', headers: spec.headers(paid.access_token) }).catch(() => {});
      }
      assert(false, 'subetha_ingest_failed', 'SubEtha refused the signing secret; the OpenAI webhook endpoint was rolled back', 502);
    }
    return new Response(JSON.stringify({ ...safeEndpoint, secret_delivered_to: new URL(body.subetha.secret_url).host, link: paid.link, cost_microdollars: paid.cost_microdollars }), { status: 201, headers });
  }
  return new Response(JSON.stringify({ ...safeEndpoint, ...(secret ? { secret } : {}), link: paid.link, cost_microdollars: paid.cost_microdollars }), { status: 201, headers });
}

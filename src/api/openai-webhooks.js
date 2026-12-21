/**
 * OpenAI webhook endpoint registration by API through an OpenAI link (task B17 VX4(b), B14 OA9
 * §12.1): lists, registers (`POST /v1/webhook_endpoints`) and deletes OpenAI project webhook
 * endpoints without storing an OpenAI API key. When `subetha` is supplied on create, DBA forwards
 * the returned Standard Webhooks signing secret (`whsec_…`) straight to SubEtha write-only and
 * never returns it in the HTTP response; otherwise it returns the secret once with `no-store`.
 *
 * Gated behind `openai_wif` (custom issuers need OpenAI support, D29).
 */
import { assert, readJson, isObject } from '../utils/errors.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { flagEnabled } from '../providers/registry.js';
import { checkLink, linkParam, noOtherMembers } from '../services/broker-input.js';
import { jsonInit, linkExchange, linkRefusal, payThroughLink } from './broker-link.js';
import { SECOND } from '../utils/time.js';

const FAMILY = 'openai-webhooks';
const VENDOR_TIMEOUT_MS = 30 * SECOND;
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
  assert(isObject(input), 'invalid_request', 'The body must be a JSON object');
  const { link, name, url, events, subetha, ...rest } = input;
  noOtherMembers(rest);
  checkLink(link);
  const cleanName = String(name ?? '').replace(/[\p{Cc}\p{Cf}]/gu, '').trim();
  assert(cleanName.length >= 1 && cleanName.length <= 120, 'invalid_name', 'name must be 1–120 characters');
  const cleanEndpointUrl = cleanUrl(url, env, 'url');
  assert(Array.isArray(events) && events.length >= 1 && events.length <= MAX_EVENTS, 'invalid_events', `events must list 1–${MAX_EVENTS} OpenAI event types`);
  const uniqueEvents = [...new Set(events)];
  assert(uniqueEvents.every(e => typeof e === 'string' && EVENT_NAME.test(e)), 'invalid_events', 'events entries must be valid OpenAI event type names (e.g. response.completed)');
  let cleanSubetha = null;
  if (subetha !== undefined && subetha !== null) {
    assert(isObject(subetha), 'invalid_request', 'subetha must be an object');
    const subExtra = Object.keys(subetha).filter(k => k !== 'secret_url' && k !== 'authorization');
    assert(!subExtra.length, 'invalid_request', `Unknown subetha members: ${subExtra.join(', ')}`);
    const secretUrl = cleanUrl(subetha.secret_url, env, 'subetha.secret_url', true);
    const authorization = typeof subetha.authorization === 'string' ? subetha.authorization.trim() : '';
    assert(authorization.length >= 8 && authorization.length <= 4096 && !/[\r\n]/.test(authorization), 'invalid_request', 'subetha.authorization is required');
    cleanSubetha = { secret_url: secretUrl, authorization };
  }
  return { link, name: cleanName, url: cleanEndpointUrl, events: uniqueEvents, subetha: cleanSubetha };
}

const searchOf = request => new URL(request.url).searchParams;

const parse = text => JSON.parse(text || '{}');

/** Answer with what `shape` makes of OpenAI's text, plus the link and the cost; its refusal when it refused. */
async function answerWith(exchange, status, shape) {
  const { response, paid, headers } = exchange;
  if (!response.ok) return linkRefusal(exchange);
  const body = await shape(await response.text());
  return new Response(JSON.stringify({ ...body, link: paid.link, cost_microdollars: paid.cost_microdollars }), { status, headers: { ...headers, 'Content-Type': 'application/json' } });
}

async function listWebhooks(request, env, auth) {
  const { paid, spec } = await payThroughLink(env, auth, { family: FAMILY, link: linkParam(searchOf(request)) });
  const exchange = await linkExchange(env, auth, paid, spec.url(paid), { method: 'GET', headers: spec.headers(paid.access_token) }, VENDOR_TIMEOUT_MS);
  return answerWith(exchange, 200, text => {
    const { data } = parse(text);
    return { items: (Array.isArray(data) ? data : []).map(({ secret: _s, ...item }) => item) };
  });
}

async function deleteWebhook(id, request, env, auth) {
  requireRecentSignIn(auth, 'delete an OpenAI webhook endpoint');
  assert(ENDPOINT_ID.test(id ?? ''), 'not_found', 'OpenAI webhook endpoint not found', 404);
  const { paid, spec } = await payThroughLink(env, auth, { family: FAMILY, link: linkParam(searchOf(request)) });
  const exchange = await linkExchange(env, auth, paid, `${spec.url(paid)}/${encodeURIComponent(id)}`, { method: 'DELETE', headers: spec.headers(paid.access_token) }, VENDOR_TIMEOUT_MS);
  return answerWith(exchange, 200, () => ({ id, deleted: true }));
}

/** Hand the signing secret to SubEtha, write-only: did it take it? */
async function deliverSecret(env, { secret_url: url, authorization }, secret) {
  try {
    const answer = await (env.SUBETHA_FETCH || vendorFetch(env))(url, {
      ...jsonInit('PATCH', { Authorization: authorization }, { secret }), redirect: 'manual', signal: AbortSignal.timeout(15 * SECOND)
    });
    return answer.ok;
  } catch { return false; }
}

/** Create a webhook endpoint in the user's OpenAI project. */
async function createWebhook(request, env, auth) {
  requireRecentSignIn(auth, 'register an OpenAI webhook endpoint');
  const { link, name, url, events, subetha } = cleanOpenaiWebhookCreate(await readJson(request, 16_384), env);
  const { paid, spec } = await payThroughLink(env, auth, { family: FAMILY, link, fee: price('trust_change') });
  const headers = spec.headers(paid.access_token);
  const exchange = await linkExchange(env, auth, paid, spec.url(paid), jsonInit('POST', headers, { name, url, events }), VENDOR_TIMEOUT_MS);
  return answerWith(exchange, 201, async text => {
    const { secret, ...endpoint } = parse(text);
    if (!subetha) return { ...endpoint, ...(secret ? { secret } : {}) };
    assert(typeof secret === 'string' && secret.length > 0, 'openai_missing_secret', 'OpenAI did not return a webhook signing secret', 502);
    if (!await deliverSecret(env, subetha, secret)) {
      // Best-effort rollback at OpenAI so no orphaned endpoint with an undelivered secret remains.
      if (endpoint.id && ENDPOINT_ID.test(String(endpoint.id))) {
        await vendorFetch(env)(`${spec.url(paid)}/${encodeURIComponent(endpoint.id)}`, { method: 'DELETE', headers }).catch(() => {});
      }
      assert(false, 'subetha_ingest_failed', 'SubEtha refused the signing secret; the OpenAI webhook endpoint was rolled back', 502);
    }
    return { ...endpoint, secret_delivered_to: new URL(subetha.secret_url).host };
  });
}

/**
 * GET|POST /api/v1/openai/webhooks and DELETE /api/v1/openai/webhooks/:id (task B17 VX4(b),
 * B14 OA9 §12.1): manage OpenAI project webhook endpoints through a live OpenAI link.
 */
export async function openaiWebhooks(route, request, env, auth) {
  assert(flagEnabled(env, 'openai_wif'), 'provider_not_available', 'OpenAI links are not enabled yet (flag openai_wif)', 503);
  if (request.method === 'GET') return listWebhooks(request, env, auth);
  if (request.method === 'DELETE') return deleteWebhook(route.params.id, request, env, auth);
  return createWebhook(request, env, auth);
}

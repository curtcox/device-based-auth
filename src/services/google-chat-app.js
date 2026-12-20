/**
 * The devicebasedauth.org Google Chat app's outbound messages (task B16 GO6, subetha `app` mode;
 * todo/google_integration.md §10.1). The Chat app is part of the Workspace add-on (§10.2). When a
 * signed-in, linked person runs `/subetha subscribe <topic>` in a space, that space is bound to
 * their DBA account (a `google_chat` installation record). A credential holding `dba:chat:send`
 * for that exact space id (subetha.us holds one per `app` endpoint) may then post into it as the
 * app: DBA signs in to Google as the Chat app's service account by workload identity federation
 * (GOOGLE_CHAT_APP; no key anywhere) with the `chat.bot` scope.
 *
 * Only spaces this account bound can be posted to, so one account cannot make the app speak in
 * another's space. When Google says the app is no longer in the space (403/404), the binding is
 * dropped. Message bodies are limited to text, cards and a thread key, and Chat mentions in text
 * are neutralised. Behind the `google_chat_app` flag (off until D35 and a live check).
 */
import { assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { vendorFetch } from '../utils/vendor-fetch.js';
import { flagEnabled } from '../providers/registry.js';
import { withProviderHold } from '../providers/platform/hold.js';
import { linkAdapter } from '../providers/links/index.js';
import { mintWorkloadJwt, operatorSubject } from './workload-issuer.js';
import { canAccess, SESSION } from '../auth/scopes.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { MINUTE } from '../utils/time.js';

export const CHAT_PROVIDER = 'google_chat';
const INSTANCE = 'app';
const SPACE_ID = /^[A-Za-z0-9_-]{4,64}$/;
export const CHAT_BOT_SCOPE = 'https://www.googleapis.com/auth/chat.bot';
const MAX_TEXT = 4096;
const MAX_CARDS_BYTES = 32 * 1024;

const enabled = env => flagEnabled(env, 'google_chat_app');
const requireEnabled = env => assert(enabled(env), 'provider_not_available', 'The Google Chat app is not enabled yet (flag google_chat_app)', 503);

/** The space id (`spaces/<id>` → `<id>`) a Chat add-on event happened in, or null. */
export function spaceOfEvent(event) {
  const chat = event?.chat ?? {};
  const name = chat.appCommandPayload?.space?.name ?? chat.messagePayload?.space?.name ?? chat.addedToSpacePayload?.space?.name ?? null;
  const id = typeof name === 'string' && name.startsWith('spaces/') ? name.slice('spaces/'.length) : null;
  return id && SPACE_ID.test(id) ? id : null;
}

/**
 * Bind the event's space to `account` (from `/subetha subscribe` by a linked person). Returns the
 * space id, or null when the app is off or the event names no space.
 */
export async function bindChatSpace(env, account, event) {
  if (!enabled(env)) return null;
  const space = spaceOfEvent(event);
  if (!space) return null;
  const s = event.chat.appCommandPayload?.space ?? event.chat.messagePayload?.space ?? {};
  const name = typeof s.displayName === 'string' ? s.displayName.replace(/[\p{Cc}\p{Cf}]/gu, '').slice(0, 100) : '';
  await rpc(env.ACCOUNTS, account, 'provider-install-put', { provider: CHAT_PROVIDER, instance: INSTANCE, id: space, target: { space: `spaces/${space}`, ...(name ? { name } : {}) }, account_kind: s.spaceType === 'DIRECT_MESSAGE' ? 'user' : 'space' });
  return space;
}

/** Trim text so its JSON form stays within `max` characters (a site event is at most 4096 bytes). */
function boundedText(text, max = 1500) {
  // eslint-disable-next-line no-control-regex -- control characters other than tab and newline go
  let t = String(text).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim();
  while (t && JSON.stringify(t).length > max) t = t.slice(0, Math.floor(t.length * 0.9));
  return t;
}

/**
 * A plain message to the app in a space (not a slash command), from a linked person: forwarded
 * only when that person's account bound the space (owner decision 2026-12-15: only the binding
 * account's own messages go to subetha). Returns the reply text, or null when the app is off or
 * the event is not a message in a space.
 */
export async function forwardChatMessage(env, account, event) {
  if (!enabled(env)) return null;
  const space = spaceOfEvent(event);
  const msg = event?.chat?.messagePayload?.message;
  if (!space || !msg) return null;
  const text = boundedText(msg.argumentText ?? msg.text ?? '');
  if (!text) return null;
  const name = typeof msg.name === 'string' && /^spaces\/[A-Za-z0-9_-]{4,64}\/messages\/[A-Za-z0-9_.-]{1,128}$/.test(msg.name) ? msg.name : undefined;
  const result = await rpc(env.ACCOUNTS, account, 'chat-app-inbound', { space, text, ...(name ? { message: name } : {}) });
  if (result.queued) return 'Sent to your subetha.us events topic.';
  if (result.reason === 'not_bound') return 'Only messages from the devicebasedauth.org account that ran /subetha subscribe in this space go to subetha.us.';
  return `Not sent: turn on devicebasedauth.org events with google.event (Dashboard, Events) and keep a balance for the provider event fee.`;
}

// The app's Google token lives only in this isolate's memory.
let cached = null;
/** Forget the cached token (tests). */
export function forgetChatAppToken() { cached = null; }

function appTarget(env) {
  let target;
  try { target = JSON.parse(env.GOOGLE_CHAT_APP || 'null'); } catch { target = null; }
  assert(target && typeof target === 'object' && target.service_account, 'provider_not_configured', 'GOOGLE_CHAT_APP (the Chat app\'s workload identity pool and service account) is not configured', 503);
  return linkAdapter('google').cleanTarget({ target, kinds: ['vertex'] });
}

async function appToken(env, now) {
  if (cached && cached.until - MINUTE > now) return cached.access_token;
  const adapter = linkAdapter('google');
  const link = { provider: 'google', kinds: ['vertex'], operations: ['vertex'], target: appTarget(env) };
  const jwt = await mintWorkloadJwt(env, { sub: operatorSubject('google'), aud: adapter.audience(link, env), alg: adapter.alg, now });
  let token;
  try { token = await adapter.exchange(jwt, link, { fetcher: vendorFetch(env), scope: CHAT_BOT_SCOPE, now }); }
  catch { assert(false, 'operator_unavailable', 'Google refused or could not be reached for the devicebasedauth.org Chat app; nothing was charged', 503); }
  cached = { access_token: token.access_token, until: now + token.expires_in * 1000 };
  return token.access_token;
}

// `<users/123>` and `<users/all>` notify people; a zero-width space after `<` keeps the text.
const neutral = text => text.replace(/<(users\/)/gi, '<​$1');

/** Check a message body: text, cardsV2 and a thread key only. */
export function cleanChatMessage(body) {
  assert(body && typeof body === 'object' && !Array.isArray(body), 'invalid_request', 'Send a JSON object with text and/or cardsV2');
  const unknown = Object.keys(body).filter(k => !['text', 'cardsV2', 'thread'].includes(k));
  assert(!unknown.length, 'invalid_request', `Only text, cardsV2 and thread are sent; not ${unknown.join(', ')}`);
  assert(body.text === undefined || (typeof body.text === 'string' && body.text.length <= MAX_TEXT), 'invalid_request', `text must be a string of up to ${MAX_TEXT} characters`);
  assert(body.cardsV2 === undefined || (Array.isArray(body.cardsV2) && body.cardsV2.length <= 2 && new TextEncoder().encode(JSON.stringify(body.cardsV2)).length <= MAX_CARDS_BYTES), 'invalid_request', `cardsV2 must be up to 2 cards in ${MAX_CARDS_BYTES / 1024} KiB`);
  assert(body.text || body.cardsV2?.length, 'invalid_request', 'A message needs text or a card');
  const key = body.thread?.threadKey;
  assert(body.thread === undefined || (typeof key === 'string' && /^[A-Za-z0-9._:-]{1,100}$/.test(key)), 'invalid_request', 'thread must be { threadKey } of up to 100 letters, digits and . _ : -');
  return { ...(body.text ? { text: neutral(body.text) } : {}), ...(body.cardsV2 ? { cardsV2: body.cardsV2 } : {}), ...(key ? { thread: { threadKey: key } } : {}) };
}

function requireBound(installations, space) {
  const row = installations.find(i => i.instance === INSTANCE && String(i.id) === space);
  assert(row, 'chat_space_not_bound', 'This space is not bound to your devicebasedauth.org account: run /subetha subscribe <topic> in it with the devicebasedauth.org Chat app', 404, { space });
}

/** `POST /api/v1/google/chat-app/spaces/:space/messages`: one message as the app (provider_proxy). */
export async function sendChatAppMessage(route, request, env, auth, now = Date.now()) {
  requireEnabled(env);
  const space = String(route.params.space ?? '');
  assert(SPACE_ID.test(space), 'not_found', 'Space not found', 404);
  const message = cleanChatMessage(await readJson(request, 64 * 1024));
  return withProviderHold(env, auth.account, { provider: CHAT_PROVIDER, kind: 'provider_proxy', amount: price('provider_proxy') }, async ({ installations, charge }) => {
    requireBound(installations, space);
    const token = await appToken(env, now);
    const query = message.thread ? '?messageReplyOption=REPLY_MESSAGE_FALLBACK_TO_NEW_THREAD' : '';
    let response;
    try {
      response = await vendorFetch(env)(`https://chat.googleapis.com/v1/spaces/${space}/messages${query}`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(10_000), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(message) });
    } catch {
      assert(false, 'provider_unavailable', 'Google Chat could not be reached; nothing was charged', 503);
    }
    const text = await response.text().catch(() => '');
    if (response.status === 401) cached = null;
    if (response.status === 403 || response.status === 404) {
      // The app was removed from the space (or never added): forget the binding.
      await rpc(env.ACCOUNTS, auth.account, 'provider-install-delete', { provider: CHAT_PROVIDER, instance: INSTANCE, id: space });
      assert(false, 'chat_app_not_in_space', 'The devicebasedauth.org Chat app is not in this space any more; add it again and run /subetha subscribe <topic>', 409, { space, vendor_status: response.status });
    }
    assert(response.ok, response.status === 429 ? 'google_throttled' : 'vendor_refused', `Google Chat answered ${response.status}; nothing was charged`, response.status === 429 ? 429 : 502, { vendor_status: response.status, ...(response.status === 429 ? { retry_after_s: Number(response.headers.get('Retry-After')) || 1 } : {}) });
    const paid = await charge(price('provider_proxy'), { provider: CHAT_PROVIDER, space });
    let name = null;
    try { name = JSON.parse(text).name ?? null; } catch { /* Google's answer without a name */ }
    return { name, space: `spaces/${space}`, cost_microdollars: paid.charged, balance_microdollars: paid.balance_microdollars };
  });
}

/** `GET /api/v1/google/chat-app/spaces` and `DELETE …/:space`: the account's bound spaces. */
export async function chatAppSpaces(route, request, env, auth) {
  requireEnabled(env);
  if (request.method === 'DELETE') {
    assert(canAccess(auth, SESSION), 'session_required', 'Unbinding a space belongs to the signed-in owner', 403);
    requireRecentSignIn(auth, 'unbind a Google Chat space');
    const space = String(route.params.space ?? '');
    assert(SPACE_ID.test(space), 'not_found', 'Space not found', 404);
    return rpc(env.ACCOUNTS, auth.account, 'provider-install-delete', { provider: CHAT_PROVIDER, instance: INSTANCE, id: space });
  }
  const { items } = await rpc(env.ACCOUNTS, auth.account, 'provider-install-list', { provider: CHAT_PROVIDER });
  return { spaces: items.map(i => ({ id: i.id, space: i.target?.space ?? `spaces/${i.id}`, name: i.target?.name ?? null, kind: i.account_kind, bound_at: i.linked_at })) };
}

/**
 * `POST /api/v1/google/push` (PUBLIC): Pub/Sub push deliveries from the operator project's
 * subscription (STATUS B16 GO4, B17 VX4; todo/google_integration.md §8.1). Behind the flags
 * `google_operator_client` and `google_pubsub_sources`.
 *
 * Every push carries a Google-signed OIDC token. It must be issued by accounts.google.com for
 * exactly this URL (`aud`), to the push service account the operator configured
 * (GOOGLE_PUBSUB_PUSH_ACCOUNT, `email`, verified). Without one the answer is 401 and nothing is read.
 *
 * A verified push names a Forms watch (`watchId`, chosen by DBA, which names the installation), so
 * it is handed to that installation's ProviderDO, which marks the watch's route for catch-up. A
 * Workspace Events CloudEvent names its subscription (`ce-source`), whose index row names the
 * installation (`watch-google-events.js`); it is queued as it is. Pushes
 * for unknown watches (a deleted route) are acknowledged (204) so Pub/Sub stops retrying them.
 *
 * `POST /api/v1/google/push/<link id>` receives Gmail pushes from the topic in a workspace link's own
 * project (`watch-google-gmail.js`). The token's audience is that URL and its `email` the link's
 * service account (recorded in the link's ProviderDO when its first route was made); the message
 * names the mailbox, and every route on the link watching it is marked for catch-up.
 * Pub/Sub costs the operator well under 0.1 µ$ per message; the receipt is free, like a channel call,
 * and the delivery it leads to is charged `provider_watch_event`.
 */
import { assert, readText } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { flagEnabled } from '../registry.js';
import { providerDoName } from '../../durable-objects/provider-do.js';
import { configuredJwks } from '../../services/oidc-keys.js';
import { issuerName } from '../../services/issuer.js';
import { vendorFetch } from '../../utils/vendor-fetch.js';
import { verifyJwt } from '../../../packages/verify/src/jwt.js';
import { decodeJws } from '../../../packages/verify/src/jose.js';
import google from './google.js';
import { FORM_WATCH_RE } from './watch-google-forms.js';
import { SUBSCRIPTION_RE, eventsItem, subscriptionInstall } from './watch-google-events.js';
import { LINK_ID_RE, LINK_INSTANCE } from './watch-google-gmail.js';

const GOOGLE_CONFIGURATION = 'https://accounts.google.com/.well-known/openid-configuration';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const cut = (v, len = 200) => typeof v === 'string' ? v.slice(0, len) : undefined;

/** The push URL, which is also the token's audience. */
export const pushUrl = env => `${issuerName(env)}/api/v1/google/push`;

/** Verify the Google-signed push token: issued for `audience`, to the service account `email`. */
async function verifyPushToken(request, env, audience = pushUrl(env), email = env.GOOGLE_PUBSUB_PUSH_ACCOUNT) {
  const refuse = () => assert(false, 'invalid_token', 'A Pub/Sub push needs a valid Google-signed token for this endpoint', 401);
  const auth = request.headers.get('Authorization') || '';
  const jwt = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!jwt || jwt.length > 8192) refuse();
  let header;
  try { ({ header } = decodeJws(jwt, 8192)); } catch { refuse(); }
  const jwks = await configuredJwks(GOOGLE_CONFIGURATION, { fetcher: vendorFetch(env), kid: header.kid });
  let claims;
  for (const issuer of ISSUERS) {
    try { ({ payload: claims } = await verifyJwt(jwt, jwks, { issuer, audience, algs: ['RS256'], maxLifetime: 3700 })); break; }
    catch (err) { if (err.message !== 'wrong_issuer') refuse(); }
  }
  if (!claims || !email || claims.email !== email || claims.email_verified !== true) refuse();
}

async function readMessage(request) {
  let body;
  try { body = JSON.parse(await readText(request, 64 * 1024)); } catch { assert(false, 'invalid_json', 'Push body is not valid JSON'); }
  return body?.message;
}

/** A Gmail push for a workspace link: `{ emailAddress, historyId }` marks that mailbox's routes. */
async function receiveLinkPush(request, env, linkId) {
  assert(LINK_ID_RE.test(linkId), 'not_found', 'Unknown link', 404);
  const doId = providerDoName('google', LINK_INSTANCE, linkId);
  const { install } = await rpc(env.PROVIDERS_DO, doId, 'get-install', {});
  assert(install?.target?.push_account, 'not_found', 'Unknown link', 404);
  await verifyPushToken(request, env, `${pushUrl(env)}/${linkId}`, install.target.push_account);
  const message = await readMessage(request);
  let data = {};
  try { data = JSON.parse(atob(String(message?.data || '').slice(0, 8192))); } catch { /* acknowledged below */ }
  const mailbox = cut(data?.emailAddress, 320)?.toLowerCase();
  const messageId = cut(message?.messageId, 100);
  if (mailbox && messageId) {
    await rpc(env.PROVIDERS_DO, doId, 'watch-receive', { items: [{ mailbox, pubsub: true, delivery_id: `gmail-push-${messageId}`, vendor_event: 'gmail.message.added' }] });
  }
  return new Response(null, { status: 204 });
}

/** Verify, read the message and hand it to its installation's ProviderDO; 204 once it is taken. */
export async function receivePubsub(request, env, route) {
  assert(flagEnabled(env, google.flag) && flagEnabled(env, 'google_pubsub_sources'), 'provider_not_available', 'Google Pub/Sub sources are not enabled yet', 503);
  if (route?.params?.link !== undefined) return receiveLinkPush(request, env, String(route.params.link));
  assert(env.GOOGLE_PUBSUB_PUSH_ACCOUNT, 'provider_not_configured', 'GOOGLE_PUBSUB_PUSH_ACCOUNT is not configured', 503);
  await verifyPushToken(request, env);
  const message = await readMessage(request);
  const attrs = message?.attributes && typeof message.attributes === 'object' ? message.attributes : {};
  const done = () => new Response(null, { status: 204 });
  const subscription = SUBSCRIPTION_RE.exec(cut(attrs['ce-source'], 300) || '')?.[1];
  if (subscription) {
    const item = eventsItem({ ...message, attributes: attrs }, subscription);
    const install = item ? await subscriptionInstall(env, subscription) : null;
    if (install) await rpc(env.PROVIDERS_DO, providerDoName('google', google.defaultInstance, install), 'watch-receive', { items: [item] });
    return done();
  }
  const watchId = cut(attrs.watchId, 64);
  const match = watchId ? FORM_WATCH_RE.exec(watchId) : null;
  const messageId = cut(message?.messageId, 100);
  // Only RESPONSES watches are made; anything else is acknowledged and dropped.
  if (!match || !messageId || attrs.eventType !== 'RESPONSES') return done();
  const item = {
    watch_id: watchId, pubsub: true, delivery_id: `pubsub-${messageId}`, vendor_event: 'response',
    data: { provider: 'google', event: 'response', form_id: cut(attrs.formId), message_id: messageId }
  };
  await rpc(env.PROVIDERS_DO, providerDoName('google', google.defaultInstance, match[1]), 'watch-receive', { items: [item] });
  return new Response(null, { status: 204 });
}

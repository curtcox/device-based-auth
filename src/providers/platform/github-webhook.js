/** GitHub App webhooks for the operator-app platform (core.js): lifecycle, membership and event routes. */
import { assert } from '../../utils/errors.js';
import { rpc } from '../../utils/rpc.js';
import { recordMembership } from '../../services/rosters.js';
import { requireAdapterEnabled } from './core.js';
import { FACT_TTL_S } from './directory-sync.js';
import { providerDoName } from './provider-ids.js';
import { trimGithubEvent } from './routes.js';

const idOf = object => object?.id ? String(object.id) : null;

/**
 * Org and team membership updates (GH7 / VX7) → RosterDO and offboarding: which organisation, team
 * and user an event is about, or null when it is not one. Facts live 3 days, as the daily
 * reconcile's (directory-github.js) that repairs missed deliveries.
 */
function membershipFact(event, payload) {
  const org = idOf(payload.organization);
  if (event === 'organization' && ['member_added', 'member_removed'].includes(payload.action)) {
    const user = idOf(payload.membership?.user);
    const role = payload.membership?.role === 'admin' ? { role: 'admin' } : {};
    return org && user ? { ids: { org_id: org, user_id: user }, user, fact: { org, ...role, member: payload.action === 'member_added' } } : null;
  }
  if (event === 'membership' && ['added', 'removed'].includes(payload.action)) {
    const team = idOf(payload.team); const user = idOf(payload.member);
    return org && team && user ? { ids: { org_id: org, team_id: team, user_id: user }, user, fact: { org, group: team, member: payload.action === 'added' } } : null;
  }
  return null;
}

/** An installation deleted, suspended or restored: its handed-out tokens go when it does. */
async function installationChanged(adapter, env, { doId, instId, payload }) {
  const { action } = payload;
  const { found } = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action });
  if (action !== 'unsuspend') {
    const { tokens } = await rpc(env.PROVIDERS_DO, doId, 'take-handed-tokens', { provider: adapter.id, instance: adapter.defaultInstance, id: instId });
    await Promise.all(tokens.map(t => adapter.revokeInstallationToken(env, t.token)));
  }
  return { action, installation_id: instId, found };
}

async function repositoriesChanged(adapter, env, { doId, instId, payload }) {
  const owner = idOf(payload.installation?.account) ?? undefined;
  const added = (payload.repositories_added || []).map(r => ({ id: String(r.id), full_name: r.full_name, private: Boolean(r.private), owner_id: owner }));
  const removed = (payload.repositories_removed || []).map(r => ({ id: String(r.id) }));
  const { updated } = await rpc(env.PROVIDERS_DO, doId, 'update-repos', { added, removed });
  return { installation_id: instId, updated };
}

async function authorizationRevoked(adapter, env, { doId, instId }) {
  const { found } = await rpc(env.PROVIDERS_DO, doId, 'set-status', { action: 'revoked' });
  return { action: 'revoked', installation_id: instId, found };
}

/** VX4(a) event routes: dedupe by X-GitHub-Delivery, trim to <= 2 KiB, enqueue for alarm delivery. */
async function enqueueForRoutes(adapter, env, { doId, instId, payload, event, deliveryId }) {
  const trimmed = trimGithubEvent(event, deliveryId, instId, payload);
  const enqueued = await rpc(env.PROVIDERS_DO, doId, 'route-enqueue', {
    delivery_id: deliveryId, event_type: 'github.event', vendor_event: event,
    repo_id: trimmed.repoId, ref: trimmed.ref, trimmed_data: trimmed.data
  });
  return { installation_id: instId, ...enqueued };
}

/** What an installation's event changes here; the rest go to the account's event routes. */
function installationHandler(event, action) {
  if (event === 'installation' && ['deleted', 'suspend', 'unsuspend'].includes(action)) return installationChanged;
  if (event === 'installation_repositories') return repositoriesChanged;
  if (event === 'github_app_authorization' && action === 'revoked') return authorizationRevoked;
  return enqueueForRoutes;
}

/**
 * Receive and process a GitHub App lifecycle, membership (GH7/VX7) and routed (GH4/VX4(a))
 * webhook (`POST /api/v1/github/webhook`, PUBLIC). Verified by HMAC-SHA256 before any state change.
 */
export async function receiveGithubWebhook(adapter, request, env) {
  requireAdapterEnabled(adapter, env);
  const rawBody = await request.text();
  const valid = await adapter.verifyWebhookSignature(env, rawBody, request.headers.get('X-Hub-Signature-256'));
  assert(valid, 'invalid_signature', 'Webhook signature did not verify', 401);
  const event = request.headers.get('X-GitHub-Event') || '';
  const deliveryId = request.headers.get('X-GitHub-Delivery') || null;
  let payload;
  try { payload = JSON.parse(rawBody); } catch { assert(false, 'invalid_json', 'Webhook body is not valid JSON'); }
  assert(payload && typeof payload === 'object', 'invalid_json', 'Webhook body is not a JSON object');

  const about = membershipFact(event, payload);
  if (about) {
    const membership = await recordMembership(env, { provider: 'github', subject: about.user }, { provider: 'github', ...about.fact, ttl_s: FACT_TTL_S, source: 'github.webhook' });
    return { received: true, event, action: payload.action, ...about.ids, membership };
  }
  const instId = idOf(payload.installation);
  if (!instId) return { received: true, event, ignored: true };
  const doId = providerDoName(adapter.id, adapter.defaultInstance, instId);
  const handle = installationHandler(event, payload.action);
  return { received: true, event, ...await handle(adapter, env, { doId, instId, payload, event, deliveryId }) };
}

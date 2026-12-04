/**
 * HTTP routes for Anthropic Linked billing (STATUS B17 VX10, B13 AN7):
 * - GET /api/v1/claude/linked-billing
 * - POST /api/v1/claude/linked-billing/start
 * - POST /api/v1/claude/linked-billing/finish
 * - POST /api/v1/claude/linked-billing/check
 * - DELETE /api/v1/claude/linked-billing
 */
import { assert, readJson, ApiError } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { randomId } from '../utils/ids.js';
import { requireRecentSignIn } from '../auth/reverify.js';
import { seal, unseal } from '../services/sealing.js';
import { linkIdentity } from '../services/identities.js';
import { b64u } from '../../packages/verify/src/jose.js';
import {
  LINKED_BILLING_DISCLOSURE, LINKED_BILLING_ISSUER,
  checkLinkedBillingConnection, ensureUserProfile, exchangeLinkedBillingCode,
  linkedBillingConfigured, linkedBillingEnabled, linkedBillingRedirectUri,
  pkceChallenge, revokeLinkedBillingToken, startLinkedBillingPar
} from '../services/claude-linked-billing.js';

const SEAL_CONTEXT = account => ({ account, gateId: 'claude-linked-billing' });

function requireLinkedBilling(env) {
  assert(linkedBillingEnabled(env), 'feature_disabled', 'Claude Linked billing is turned off on this server (flag anthropic_linked_billing)', 503);
  assert(linkedBillingConfigured(env), 'feature_not_configured', 'Claude Linked billing is not configured on this server (ANTHROPIC_OAUTH_CLIENT_ID, DBA_OPERATOR_PAYERS, DBA_WORKLOAD_KEYS, GATE_SEALING_KEYS)', 503);
}

/** Dispatch /api/v1/claude/linked-billing routes. */
export async function claudeLinkedBilling(route, request, env, auth) {
  if (request.method === 'GET') {
    const status = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-get');
    return { enabled: linkedBillingEnabled(env), configured: linkedBillingConfigured(env), ...status };
  }
  requireLinkedBilling(env);

  if (route.path.endsWith('/start')) {
    requireRecentSignIn(auth, 'connect Claude Linked billing');
    const body = await readJson(request, 4096).catch(() => ({}));
    const redirectUri = linkedBillingRedirectUri(env, body.redirect_uri);
    const current = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-get');
    assert(!current.require_zdr, 'zdr_requires_link', 'This account requires ZDR/HIPAA; Linked billing runs in devicebasedauth.org\'s Anthropic organization. Create an Anthropic workload link instead.', 409);
    const userProfileId = await ensureUserProfile(env, auth.account, current.user_profile_id);
    const state = randomId('clb', 20);
    const verifier = b64u(crypto.getRandomValues(new Uint8Array(32)));
    const challenge = await pkceChallenge(verifier);
    await rpc(env.ACCOUNTS, auth.account, 'claude-linked-start', { state, verifier, redirect_uri: redirectUri, user_profile_id: userProfileId });
    const par = await startLinkedBillingPar(env, { userProfileId, redirectUri, state, challenge });
    return { authorize_url: par.authorize_url, state, user_profile_id: userProfileId, redirect_uri: redirectUri, disclosure: LINKED_BILLING_DISCLOSURE };
  }

  if (route.path.endsWith('/finish')) {
    requireRecentSignIn(auth, 'finish connecting Claude Linked billing');
    const body = await readJson(request, 8192);
    assert(typeof body.state === 'string' && body.state.length >= 8 && body.state.length <= 128, 'invalid_state', 'state is required');
    assert(typeof body.code === 'string' && body.code.length >= 4 && body.code.length <= 512, 'invalid_code', 'code is required');
    assert(body.iss === LINKED_BILLING_ISSUER, 'invalid_issuer', `iss must be ${LINKED_BILLING_ISSUER} (RFC 9207 issuer check)`, 400);
    const pending = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-take-state', { state: body.state });
    const exchanged = await exchangeLinkedBillingCode(env, { code: body.code, verifier: pending.verifier, redirectUri: pending.redirect_uri });
    const sealed_refresh_token = await seal(env, SEAL_CONTEXT(auth.account), new TextEncoder().encode(exchanged.refresh_token));
    const saved = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-finish', {
      user_profile_id: pending.user_profile_id,
      connection_id: exchanged.connection_id,
      organization_id: exchanged.organization_id,
      sealed_refresh_token,
      price: price('trust_change')
    });
    // AN10 side effect: also link the Claude organization as a linked identity when returned.
    let identity_linked = false;
    if (exchanged.organization_id) {
      try {
        await linkIdentity(env, auth.account, { provider: 'anthropic', subject: exchanged.organization_id, display: { organization_id: exchanged.organization_id } });
        identity_linked = true;
      } catch (error) {
        if (!(error instanceof ApiError) || error.code !== 'identity_already_linked') throw error;
      }
    }
    return { enabled: true, configured: true, ...saved, identity_linked };
  }

  if (route.path.endsWith('/check')) {
    const current = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-get');
    assert(current.connected, 'not_found', 'No Claude Linked billing connection on this account', 404);
    const checked = await checkLinkedBillingConnection(env, { userProfileId: current.user_profile_id, connectionId: current.connection_id });
    if (checked.ok) return { enabled: true, configured: true, ...(await rpc(env.ACCOUNTS, auth.account, 'claude-linked-result', { status: 'live' })) };
    if (checked.transient) assert(false, checked.code, checked.message, 503);
    return { enabled: true, configured: true, ...(await rpc(env.ACCOUNTS, auth.account, 'claude-linked-result', { status: 'needs_attention', code: checked.code, message: checked.message, event_kind: 'link_failed' })) };
  }

  if (request.method === 'DELETE') {
    requireRecentSignIn(auth, 'disconnect Claude Linked billing');
    const deleted = await rpc(env.ACCOUNTS, auth.account, 'claude-linked-delete');
    if (deleted.sealed_refresh_token) {
      try {
        const plain = new TextDecoder().decode(await unseal(env, SEAL_CONTEXT(auth.account), deleted.sealed_refresh_token));
        await revokeLinkedBillingToken(env, plain);
      } catch { /* best-effort revoke */ }
    }
    return { deleted: true, connection_id: deleted.connection_id };
  }

  assert(false, 'not_found', 'Not found', 404);
}

import { AUTHENTICATED, PUBLIC, SESSION, EMA_SCOPE } from '../auth/scopes.js';
import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { flagEnabled, providerStatus } from '../providers/registry.js';
import { workloadDiscovery, workloadJwks } from '../services/workload-issuer.js';
import { links } from './links.js';
import { trustPolicies, workloadToken } from './workload.js';
import { identities, devLinkIdentity, devMembership } from './identities.js';
import { startIdentityLink, finishIdentityLink } from '../services/identity-signin.js';
import { groupInvites } from './group-invites.js';
import { receiveSecurityEvent } from '../services/ssf.js';
import { assertionIssuers, emaSetup } from './assertion-issuers.js';
import { gateway, gatewayResourceMetadata, gatewayPolicyRoute, agentKeys, agentKeyExchange } from './gateway.js';
import { brokerCall, brokerFollowUp } from './broker.js';
import { claudeLinkedBilling } from './claude-linked.js';
import { openaiModeration } from './moderation.js';
import { openaiWebhooks } from './openai-webhooks.js';
import { openaiAudioTranscriptions } from './openai-audio.js';
import { brokerBatches } from './broker-batches.js';
import { brokerSessionCreate, brokerSessionRead } from './broker-sessions.js';
import { brokerRealtimeSecret, brokerClaudeUsage, brokerAzureUsage } from './broker-extras.js';
import { provenanceStatement } from './provenance.js';
import { oauthClients } from './oauth-clients.js';
import { handleProviderPlatform } from './provider-platform.js';
import { googleDirectory } from '../providers/platform/directory-google.js';
import { entraDirectory } from '../providers/platform/directory-entra.js';
import { githubDirectory } from '../providers/platform/directory-github.js';
import { githubSecretScanning } from '../services/secret-scanning.js';
import { verifyGithubAttestation } from '../services/sigstore.js';
import { entraMfaDiscovery, entraMfaJwks, entraMfaAuthorize, entraMfaComplete } from '../services/entra-mfa.js';
import { workspaceAddonManifest, workspaceAddonEvent } from '../services/google-workspace-addon.js';

const V1 = '/api/v1';

/**
 * The vendor-integration routes (STATUS B17, todo/vendor_integrations.md), declared literally here
 * and spread into API_ROUTES (src/index.js), which stays the only dispatch table. `d37: true`
 * marks routes priced by the D37 family prices (settled 2026-12-01): with the flag d37_prices
 * turned off they answer 503 prices_pending, dry runs included.
 */
export const VENDOR_ROUTES = [
  { method: 'GET', path: '/workload/.well-known/openid-configuration', access: PUBLIC, handler: 'workload-discovery' },
  { method: 'GET', path: '/workload/jwks.json', access: PUBLIC, handler: 'workload-jwks' },
  // MS12 §12.4: Microsoft Entra External MFA provider (dedicated RS256 + x5c issuer /entra-mfa; flag entra_external_mfa).
  { method: 'GET', path: '/entra-mfa/.well-known/openid-configuration', access: PUBLIC, handler: 'entra-mfa-discovery', free: true },
  { method: 'GET', path: '/entra-mfa/jwks.json', access: PUBLIC, handler: 'entra-mfa-jwks', free: true },
  { method: 'GET', path: '/entra-mfa/authorize', access: PUBLIC, handler: 'entra-mfa-authorize', free: true },
  { method: 'POST', path: '/entra-mfa/authorize', access: PUBLIC, handler: 'entra-mfa-authorize', free: true },
  { method: 'POST', path: `${V1}/entra-mfa/complete`, access: AUTHENTICATED, handler: 'entra-mfa-complete', billable: 'login' },
  // GO8/GO9 §12.1–§12.2: Google Workspace HTTP-runtime add-on, link previews and Workspace Studio steps (flag google_workspace_addon).
  { method: 'GET', path: '/workspace-addon/manifest.json', access: PUBLIC, handler: 'workspace-addon-manifest', free: true },
  { method: 'POST', path: '/workspace-addon/event', access: PUBLIC, handler: 'workspace-addon-event', free: true },
  { method: 'GET', path: `${V1}/providers`, access: PUBLIC, handler: 'providers' },
  { method: 'GET', path: `${V1}/links`, access: 'links:read', handler: 'links' },
  { method: 'POST', path: `${V1}/links`, access: 'links:write', handler: 'links', billable: 'trust_change', d37: true },
  { method: 'GET', path: `${V1}/links/:id`, access: 'links:read', handler: 'links' },
  { method: 'PATCH', path: `${V1}/links/:id`, access: 'links:write', handler: 'links', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/links/:id`, access: 'links:write', handler: 'links' },
  { method: 'POST', path: `${V1}/links/:id/verify`, access: 'links:write', handler: 'links' },
  { method: 'POST', path: `${V1}/links/:id/token`, access: 'links:token', handler: 'links', billable: 'link_token', d37: true },
  { method: 'GET', path: `${V1}/workload/trust-policies`, access: 'workload:read', handler: 'trust-policies' },
  { method: 'POST', path: `${V1}/workload/trust-policies`, access: 'workload:write', handler: 'trust-policies', billable: 'trust_change', d37: true },
  { method: 'GET', path: `${V1}/workload/trust-policies/:id`, access: 'workload:read', handler: 'trust-policies' },
  { method: 'DELETE', path: `${V1}/workload/trust-policies/:id`, access: 'workload:write', handler: 'trust-policies' },
  { method: 'POST', path: `${V1}/workload/token`, access: PUBLIC, handler: 'workload-token', billable: 'workload_exchange', d37: true },
  { method: 'GET', path: `${V1}/identities`, access: 'identity:read', handler: 'identities' },
  { method: 'DELETE', path: `${V1}/identities/:id`, access: 'identity:write', handler: 'identities' },
  { method: 'POST', path: `${V1}/identities/link`, access: SESSION, handler: 'identity-link' },
  { method: 'POST', path: `${V1}/identities/link/finish`, access: SESSION, handler: 'identity-link-finish' },
  { method: 'POST', path: `${V1}/dev/identities`, access: SESSION, handler: 'dev-identities' },
  { method: 'GET', path: `${V1}/memberships`, access: 'identity:read', handler: 'memberships' },
  { method: 'POST', path: `${V1}/dev/roster`, access: SESSION, handler: 'dev-roster' },
  { method: 'GET', path: `${V1}/group-invites`, access: AUTHENTICATED, handler: 'group-invites' },
  { method: 'POST', path: `${V1}/group-invites/settings`, access: SESSION, handler: 'group-invites' },
  { method: 'POST', path: `${V1}/group-invites/:id/mute`, access: SESSION, handler: 'group-invites' },
  { method: 'POST', path: `${V1}/group-invites/:id/answer`, access: AUTHENTICATED, handler: 'group-invites' },
  { method: 'DELETE', path: `${V1}/group-invites/mutes/:id`, access: SESSION, handler: 'group-invites' },
  { method: 'GET', path: `${V1}/assertion-issuers`, access: 'identity:read', handler: 'assertion-issuers' },
  { method: 'POST', path: `${V1}/assertion-issuers`, access: 'identity:write', handler: 'assertion-issuers', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/assertion-issuers/:id`, access: 'identity:write', handler: 'assertion-issuers' },
  // EMA express setup (AN10): only a token Claude's client got with ema_issuer:manage.
  { method: 'PUT', path: `${V1}/ema/issuer`, access: EMA_SCOPE, handler: 'ema-setup', billable: 'trust_change', d37: true },
  // The gateway connector (VX8): one MCP endpoint for every site, authenticating its own callers
  // (a gateway access token or an agent key), so PUBLIC here. Its price is a D37 family price.
  { method: 'POST', path: '/mcp/all', access: PUBLIC, handler: 'gateway', billable: 'gateway_call', d37: true },
  { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp/all', access: PUBLIC, handler: 'gateway-resource' },
  { method: 'GET', path: `${V1}/gateway/policy`, access: PUBLIC, handler: 'gateway-policy', free: true },
  // Agent keys (VX9): dbag_ keys bound to a connector record of their own, for the gateway.
  { method: 'GET', path: `${V1}/agent-keys`, access: 'credentials:read', handler: 'agent-keys' },
  { method: 'POST', path: `${V1}/agent-keys`, access: SESSION, handler: 'agent-keys', billable: 'issue' },
  { method: 'POST', path: `${V1}/agent-keys/:cid/renew`, access: SESSION, handler: 'agent-keys', billable: 'renew' },
  // The agent key authenticates itself (like the gateway), so PUBLIC here.
  { method: 'POST', path: `${V1}/agent-keys/exchange`, access: PUBLIC, handler: 'agent-key-exchange', billable: 'token' },
  // Registered clients (VX6): confidential OAuth clients registered by hand on the dashboard.
  { method: 'GET', path: `${V1}/oauth-clients`, access: SESSION, handler: 'oauth-clients' },
  { method: 'POST', path: `${V1}/oauth-clients`, access: SESSION, handler: 'oauth-clients', free: true },
  { method: 'DELETE', path: `${V1}/oauth-clients/:id`, access: SESSION, handler: 'oauth-clients' },
  // The model broker (VX10): a model family's API through the account's own provider link. Access
  // is the scope models:invoke, checked by the handler against the request's model (api/broker.js).
  { method: 'POST', path: `${V1}/claude/messages`, access: AUTHENTICATED, handler: 'broker', family: 'claude', billable: 'broker_fee', d37: true },
  // Anthropic Linked billing (STATUS B17 VX10, B13 AN7; gated by anthropic_linked_billing).
  { method: 'GET', path: `${V1}/claude/linked-billing`, access: 'links:read', handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/claude/linked-billing/start`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/claude/linked-billing/finish`, access: SESSION, handler: 'claude-linked-billing', billable: 'trust_change', d37: true },
  { method: 'POST', path: `${V1}/claude/linked-billing/check`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'DELETE', path: `${V1}/claude/linked-billing`, access: SESSION, handler: 'claude-linked-billing' },
  { method: 'POST', path: `${V1}/openai/responses`, access: AUTHENTICATED, handler: 'broker', family: 'openai', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/realtime/client_secrets`, access: AUTHENTICATED, handler: 'broker-realtime', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/audio/transcriptions`, access: AUTHENTICATED, handler: 'openai-audio', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/moderations`, access: AUTHENTICATED, handler: 'openai-moderation', billable: 'moderation' },
  { method: 'GET', path: `${V1}/openai/webhooks`, access: 'links:read', handler: 'openai-webhooks', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/webhooks`, access: SESSION, handler: 'openai-webhooks', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/openai/webhooks/:id`, access: SESSION, handler: 'openai-webhooks', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/responses/:id`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/responses/:id/cancel`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  { method: 'DELETE', path: `${V1}/openai/responses/:id`, access: AUTHENTICATED, handler: 'broker-follow-up', billable: 'broker_fee', d37: true },
  // OpenAI Batches & Anthropic Message Batches on the shared broker (VX10, OA8 §11.4, AN8).
  { method: 'GET', path: `${V1}/openai/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/openai/batches/:id`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/openai/batches/:id/cancel`, access: AUTHENTICATED, handler: 'broker-batches', family: 'openai-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/batches`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/batches/:id`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/batches/:id/cancel`, access: AUTHENTICATED, handler: 'broker-batches', family: 'claude-batches', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/gemini/generate`, access: AUTHENTICATED, handler: 'broker', family: 'gemini', billable: 'broker_fee', d37: true },
  // Managed Agents sessions and usage reports through provider links (VX10).
  { method: 'GET', path: `${V1}/claude/usage`, access: 'links:read', handler: 'broker-usage', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/azure/usage`, access: 'links:read', handler: 'broker-azure-usage', billable: 'broker_fee', d37: true },
  { method: 'POST', path: `${V1}/claude/sessions`, access: AUTHENTICATED, handler: 'broker-session-create', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/sessions/:id`, access: AUTHENTICATED, handler: 'broker-session-read', billable: 'broker_fee', d37: true },
  { method: 'GET', path: `${V1}/claude/sessions/:id/events`, access: AUTHENTICATED, handler: 'broker-session-read', events: true, billable: 'broker_fee', d37: true },
  // RFC 8935 push delivery of Security Event Tokens (VX7). Free: a bounded operator cost.
  // Provenance statements (VX12, spec/provenance.md): provenance:sign, or a GitHub Actions workload
  // credential whose wl.github claim is the source (checked by the handler).
  { method: 'POST', path: `${V1}/provenance`, access: AUTHENTICATED, handler: 'provenance', billable: 'provenance_sign', d37: true },
  { method: 'POST', path: `${V1}/ssf/:provider`, access: PUBLIC, handler: 'ssf', free: true },
  // VX3 operator-app data platform — GitHub App (STATUS B12 GH1, B17 VX3; gated by github_app).
  { method: 'GET', path: `${V1}/github/install`, access: SESSION, handler: 'provider-install-info', provider: 'github' },
  { method: 'GET', path: `${V1}/github/installations`, access: SESSION, handler: 'provider-installs', provider: 'github' },
  { method: 'POST', path: `${V1}/github/installations`, access: SESSION, handler: 'provider-installs', provider: 'github' },
  { method: 'DELETE', path: `${V1}/github/installations/:id`, access: SESSION, handler: 'provider-installs', provider: 'github' },
  { method: 'POST', path: `${V1}/github/installations/:id/revoke-tokens`, access: SESSION, handler: 'provider-revoke-tokens', provider: 'github' },
  { method: 'GET', path: `${V1}/github/routes`, access: SESSION, handler: 'provider-routes', provider: 'github' },
  { method: 'POST', path: `${V1}/github/routes`, access: SESSION, handler: 'provider-routes', provider: 'github', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/github/routes/:id`, access: SESSION, handler: 'provider-routes', provider: 'github' },
  { method: 'POST', path: `${V1}/github/token`, access: AUTHENTICATED, handler: 'provider-token', provider: 'github', billable: 'provider_token', d37: true },
  { method: 'GET', path: `${V1}/github/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'github', billable: 'provider_proxy', d37: true },
  { method: 'POST', path: `${V1}/github/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'github', billable: 'provider_proxy', d37: true },
  { method: 'PUT', path: `${V1}/github/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'github', billable: 'provider_proxy', d37: true },
  { method: 'PATCH', path: `${V1}/github/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'github', billable: 'provider_proxy', d37: true },
  { method: 'DELETE', path: `${V1}/github/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'github', billable: 'provider_proxy', d37: true },
  // VX12 imports: one fixed version of a file with a proxy-asserted provenance statement (imports.js).
  { method: 'POST', path: `${V1}/github/import`, access: AUTHENTICATED, handler: 'provider-import', provider: 'github', billable: 'provider_import', d37: true },
  { method: 'POST', path: `${V1}/github/webhook`, access: PUBLIC, handler: 'provider-webhook', provider: 'github', free: true },
  // GH8: GitHub secret scanning partner reports, signed by GitHub; operator cost (secret-scanning.js).
  { method: 'POST', path: `${V1}/github/secret-scanning`, access: PUBLIC, handler: 'github-secret-scanning', free: true },
  // GH5 §9.3: Sigstore build-provenance attestation verification (stateless, offline, free).
  { method: 'POST', path: `${V1}/github/attestations/verify`, access: PUBLIC, handler: 'github-attestation-verify', free: true },
  // VX3 operator-app data platform — Microsoft Graph (STATUS B15 MS1, B17 VX3; gated by microsoft_operator_app).
  { method: 'GET', path: `${V1}/microsoft/install`, access: SESSION, handler: 'provider-install-info', provider: 'microsoft' },
  { method: 'GET', path: `${V1}/microsoft/installations`, access: SESSION, handler: 'provider-installs', provider: 'microsoft' },
  { method: 'POST', path: `${V1}/microsoft/installations`, access: SESSION, handler: 'provider-installs', provider: 'microsoft' },
  { method: 'DELETE', path: `${V1}/microsoft/installations/:id`, access: SESSION, handler: 'provider-installs', provider: 'microsoft' },
  // VX4(a) watch routes — Graph change notifications (STATUS B15 MS4). The receipts are public.
  { method: 'GET', path: `${V1}/microsoft/routes`, access: SESSION, handler: 'provider-routes', provider: 'microsoft' },
  { method: 'POST', path: `${V1}/microsoft/routes`, access: SESSION, handler: 'provider-routes', provider: 'microsoft', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/microsoft/routes/:id`, access: SESSION, handler: 'provider-routes', provider: 'microsoft' },
  { method: 'POST', path: `${V1}/microsoft/notifications/:ref`, access: PUBLIC, handler: 'provider-watch', provider: 'microsoft', free: true },
  { method: 'POST', path: `${V1}/microsoft/lifecycle/:ref`, access: PUBLIC, handler: 'provider-watch-lifecycle', provider: 'microsoft', free: true },
  { method: 'POST', path: `${V1}/microsoft/token`, access: AUTHENTICATED, handler: 'provider-token', provider: 'microsoft', billable: 'provider_token', d37: true },
  { method: 'GET', path: `${V1}/microsoft/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'microsoft', billable: 'provider_proxy', d37: true },
  { method: 'POST', path: `${V1}/microsoft/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'microsoft', billable: 'provider_proxy', d37: true },
  { method: 'PUT', path: `${V1}/microsoft/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'microsoft', billable: 'provider_proxy', d37: true },
  { method: 'PATCH', path: `${V1}/microsoft/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'microsoft', billable: 'provider_proxy', d37: true },
  { method: 'DELETE', path: `${V1}/microsoft/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'microsoft', billable: 'provider_proxy', d37: true },
  { method: 'POST', path: `${V1}/microsoft/import`, access: AUTHENTICATED, handler: 'provider-import', provider: 'microsoft', billable: 'provider_import', d37: true },
  // VX3 operator-app data platform — Google Workspace (STATUS B16 GO1, B17 VX3; gated by google_operator_client).
  { method: 'GET', path: `${V1}/google/install`, access: SESSION, handler: 'provider-install-info', provider: 'google' },
  { method: 'GET', path: `${V1}/google/installations`, access: SESSION, handler: 'provider-installs', provider: 'google' },
  { method: 'POST', path: `${V1}/google/installations`, access: SESSION, handler: 'provider-installs', provider: 'google' },
  { method: 'DELETE', path: `${V1}/google/installations/:id`, access: SESSION, handler: 'provider-installs', provider: 'google' },
  // VX4(a) watch routes — Calendar and Drive push channels (STATUS B16 GO4). The receipt is public.
  { method: 'GET', path: `${V1}/google/routes`, access: SESSION, handler: 'provider-routes', provider: 'google' },
  { method: 'POST', path: `${V1}/google/routes`, access: SESSION, handler: 'provider-routes', provider: 'google', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/google/routes/:id`, access: SESSION, handler: 'provider-routes', provider: 'google' },
  { method: 'POST', path: `${V1}/google/channels/:ref`, access: PUBLIC, handler: 'provider-watch', provider: 'google', free: true },
  // Pub/Sub pushes from the operator project's subscription (Forms watches); a Google-signed token, checked by the handler.
  { method: 'POST', path: `${V1}/google/push`, access: PUBLIC, handler: 'provider-pubsub', provider: 'google', free: true },
  // Gmail pushes from a workspace link's own project; a Google-signed token for the link's service account.
  { method: 'POST', path: `${V1}/google/push/:link`, access: PUBLIC, handler: 'provider-pubsub', provider: 'google', free: true },
  // G6 Google Directory membership sync on a workspace link (STATUS B17 VX7; flag google_directory).
  { method: 'GET', path: `${V1}/google/directory/:link`, access: SESSION, handler: 'google-directory' },
  { method: 'PUT', path: `${V1}/google/directory/:link`, access: SESSION, handler: 'google-directory', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/google/directory/:link`, access: SESSION, handler: 'google-directory' },
  // G6 Entra group sync on an Azure graph link (STATUS B17 VX7; flag entra_directory).
  { method: 'GET', path: `${V1}/microsoft/directory/:link`, access: SESSION, handler: 'entra-directory' },
  { method: 'PUT', path: `${V1}/microsoft/directory/:link`, access: SESSION, handler: 'entra-directory', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/microsoft/directory/:link`, access: SESSION, handler: 'entra-directory' },
  // GH7 G6 GitHub's daily membership reconcile on an organisation installation (STATUS B12, B17 VX7; flag github_directory).
  { method: 'GET', path: `${V1}/github/directory/:installation`, access: SESSION, handler: 'github-directory' },
  { method: 'PUT', path: `${V1}/github/directory/:installation`, access: SESSION, handler: 'github-directory', billable: 'trust_change', d37: true },
  { method: 'DELETE', path: `${V1}/github/directory/:installation`, access: SESSION, handler: 'github-directory' },
  { method: 'POST', path: `${V1}/google/token`, access: AUTHENTICATED, handler: 'provider-token', provider: 'google', billable: 'provider_token', d37: true },
  { method: 'GET', path: `${V1}/google/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'google', billable: 'provider_proxy', d37: true },
  { method: 'POST', path: `${V1}/google/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'google', billable: 'provider_proxy', d37: true },
  { method: 'PUT', path: `${V1}/google/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'google', billable: 'provider_proxy', d37: true },
  { method: 'PATCH', path: `${V1}/google/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'google', billable: 'provider_proxy', d37: true },
  { method: 'DELETE', path: `${V1}/google/proxy/*path`, access: AUTHENTICATED, handler: 'provider-proxy', provider: 'google', billable: 'provider_proxy', d37: true },
  { method: 'POST', path: `${V1}/google/import`, access: AUTHENTICATED, handler: 'provider-import', provider: 'google', billable: 'provider_import', d37: true }
];

export const VENDOR_HANDLERS = new Set(VENDOR_ROUTES.map(r => r.handler));

/** Refuse a D37-priced route while those prices are pending (before any work or quote). */
export function requireSettledPrices(route, env) {
  assert(!route.d37 || flagEnabled(env, 'd37_prices'), 'prices_pending', 'This operation is turned off (flag d37_prices)', 503);
}

/** Dispatch one vendor route (already authenticated and access-checked). */
export async function handleVendor(route, request, env, auth) {
  requireSettledPrices(route, env);
  switch (route.handler) {
    case 'workload-discovery': return Response.json(workloadDiscovery(env), { headers: { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
    case 'workload-jwks': return Response.json(await workloadJwks(env), { headers: { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' } });
    case 'entra-mfa-discovery': return Response.json(entraMfaDiscovery(env), { headers: { 'Cache-Control': 'public, max-age=3600', 'Access-Control-Allow-Origin': '*' } });
    case 'entra-mfa-jwks': return Response.json(await entraMfaJwks(env), { headers: { 'Cache-Control': 'public, max-age=300', 'Access-Control-Allow-Origin': '*' } });
    case 'entra-mfa-authorize': return entraMfaAuthorize(request, env);
    case 'entra-mfa-complete': return entraMfaComplete(request, env, auth);
    case 'workspace-addon-manifest': return Response.json(workspaceAddonManifest(env), { headers: { 'Cache-Control': 'public, max-age=3600' } });
    case 'workspace-addon-event': return Response.json(await workspaceAddonEvent(request, env));
    case 'providers': return providerStatus(env);
    case 'links': return links(route, request, env, auth);
    case 'google-directory': return googleDirectory(route, request, env, auth);
    case 'entra-directory': return entraDirectory(route, request, env, auth);
    case 'github-directory': return githubDirectory(route, request, env, auth);
    case 'github-secret-scanning': return githubSecretScanning(request, env);
    case 'github-attestation-verify': return verifyGithubAttestation(request, env);
    case 'trust-policies': return trustPolicies(route, request, env, auth);
    case 'workload-token': return workloadToken(request, env);
    case 'identities': return identities(route, request, env, auth);
    case 'dev-identities': return devLinkIdentity(request, env, auth);
    case 'identity-link': return startIdentityLink(request, env, auth);
    case 'identity-link-finish': return finishIdentityLink(request, env, auth);
    case 'memberships': return rpc(env.ACCOUNTS, auth.account, 'list-memberships');
    case 'dev-roster': return devMembership(request, env);
    case 'group-invites': return groupInvites(route, request, env, auth);
    case 'assertion-issuers': return assertionIssuers(route, request, env, auth);
    case 'ema-setup': return emaSetup(request, env, auth);
    case 'gateway': return gateway(request, env);
    case 'gateway-resource': return gatewayResourceMetadata(env);
    case 'gateway-policy': return gatewayPolicyRoute(request);
    case 'agent-keys': return agentKeys(route, request, env, auth);
    case 'agent-key-exchange': return agentKeyExchange(request, env);
    case 'oauth-clients': return oauthClients(route, request, env, auth);
    case 'broker': return brokerCall(route, request, env, auth);
    case 'claude-linked-billing': return claudeLinkedBilling(route, request, env, auth);
    case 'openai-moderation': return openaiModeration(route, request, env, auth);
    case 'openai-webhooks': return openaiWebhooks(route, request, env, auth);
    case 'openai-audio': return openaiAudioTranscriptions(route, request, env, auth);
    case 'broker-batches': return brokerBatches(route, request, env, auth);
    case 'broker-realtime': return brokerRealtimeSecret(route, request, env, auth);
    case 'broker-usage': return brokerClaudeUsage(route, request, env, auth);
    case 'broker-azure-usage': return brokerAzureUsage(route, request, env, auth);
    case 'broker-follow-up': return brokerFollowUp(route, request, env, auth);
    case 'broker-session-create': return brokerSessionCreate(route, request, env, auth);
    case 'broker-session-read': return brokerSessionRead(route, request, env, auth);
    case 'provenance': return provenanceStatement(request, env, auth);
    case 'ssf': {
      // RFC 8935: 202 with no body, whether or not any event was about a linked identity.
      await receiveSecurityEvent(env, route.params.provider, (await readText(request, 16384)).trim());
      return new Response(null, { status: 202 });
    }
    case 'provider-install-info':
    case 'provider-installs':
    case 'provider-revoke-tokens':
    case 'provider-routes':
    case 'provider-token':
    case 'provider-proxy':
    case 'provider-import':
    case 'provider-webhook':
    case 'provider-watch':
    case 'provider-watch-lifecycle':
    case 'provider-pubsub':
      return handleProviderPlatform(route, request, env, auth);
  }
  assert(false, 'not_found', 'Not found', 404);
}

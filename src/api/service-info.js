import { assert } from '../utils/errors.js';
import { price, priceTable, PRICES, MINIMUM_DEPOSIT_CENTS } from '../utils/pricing.js';
import { CORS } from '../utils/cors.js';
import { jwks, issuerName, appAudience } from '../services/issuer.js';
import { emailConfigured } from '../services/email.js';
import { topupUrl } from '../durable-objects/tally.js';
import { circleGatesAvailable, identityGatesAvailable } from '../durable-objects/circle-gates.js';
import { problemReportSettings } from '../services/problem-reports.js';
import { flagEnabled } from '../providers/registry.js';
import { linkProviders } from '../providers/links/index.js';
import { directorySyncs, groupGateSources } from '../providers/platform/directories.js';
import { trustKinds } from '../providers/trust/index.js';
import { PAYERS } from '../services/broker.js';
import { operatorOffered } from '../services/broker-operator.js';
import { OPERATOR_FAMILIES } from '../services/operator-families.js';
import { linkedBillingOffered } from '../services/claude-linked-billing.js';
import { GATE_KINDS } from '../../packages/verify/src/index.js';
import { identityLinkWays } from '../services/identity-from-sign-in.js';
import { pushPublicKey } from './push.js';

/** GET /health: liveness, the environment and the deployed commit. */
export const health = env => ({ status: 'ok', environment: env.ENVIRONMENT, git_sha: env.GIT_SHA || 'local' });

/** GET /.well-known/jwks.json: the issuer's public keys, cacheable for an hour. */
export const jwksResponse = env => new Response(JSON.stringify(jwks(env)), {
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=3600', ...CORS }
});

/** Who can pay for a model call here: a link of the caller's own always can. */
function modelPayers(env) {
  const offered = { link: true, linked: linkedBillingOffered(env), balance: Object.keys(OPERATOR_FAMILIES).some(family => operatorOffered(env, family)) };
  return PAYERS.filter(payer => offered[payer]);
}

/** The kinds of gate an account can have here, so that a site asks for no other. */
function gateKinds(env) {
  const offered = { group: groupGateSources(env).length > 0, digital_credential: flagEnabled(env, 'google_digital_credentials'), circle: circleGatesAvailable(env), identity: identityGatesAvailable(env) };
  return GATE_KINDS.filter(kind => offered[kind] !== false);
}

/** GET /api/public/config: what the static site needs to know about this deployment. */
export async function publicConfig(env) {
  return {
    local: env.ENVIRONMENT === 'local', environment: env.ENVIRONMENT, issuer: issuerName(env), audience: appAudience(env),
    app_origin: env.APP_ORIGIN, status_origin: env.STATUS_ORIGIN, clerk_publishable_key: env.CLERK_PUBLISHABLE_KEY || null,
    prices: PRICES, price_table: priceTable(), minimum_deposit_cents: MINIMUM_DEPOSIT_CENTS, topup_url: topupUrl(env),
    push_public_key: await pushPublicKey(env), security_email: emailConfigured(env), circles: circleGatesAvailable(env), identity_gates: identityGatesAvailable(env), link_identities: identityLinkWays(env),
    link_providers: linkProviders(env), directory_syncs: directorySyncs(env), github_app: flagEnabled(env, 'github_app'),
    model_payers: modelPayers(env), gmail_routes: flagEnabled(env, 'google_operator_client'), gate_kinds: gateKinds(env),
    group_gate_sources: groupGateSources(env), trust_kinds: trustKinds(env),
    git_sha: env.GIT_SHA || 'local', problem_reports: problemReportSettings(env.PROBLEM_REPORTS)
  };
}

/** GET /api/v1/quote?op=…: the price of one operation. */
export function quote(request) {
  const op = new URL(request.url).searchParams.get('op');
  assert(Object.hasOwn(PRICES, op || ''), 'invalid_operation', `op must be one of ${Object.keys(PRICES).join(', ')}`);
  return { op, quote_microdollars: price(op) };
}

/**
 * POST /api/v1/dpop-nonce. A client that cannot retry (`dba curl`, `dba headers`) asks for the
 * nonce first; free, and a fresh object answers it with the 401 use_dpop_nonce that carries the
 * same nonce.
 */
export const dpopNonce = auth => new Response(JSON.stringify({ dpop_nonce: auth.device.dpop_nonce, cost_microdollars: 0 }), {
  headers: { 'Content-Type': 'application/json', 'DPoP-Nonce': auth.device.dpop_nonce, ...CORS }
});

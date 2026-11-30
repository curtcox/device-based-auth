import { assert, readText } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { canAccess } from '../auth/scopes.js';
import { evaluateGrants } from '../../packages/verify/src/index.js';
import { BROKER_MAX_BODY, BROKER_SCOPE, FAMILIES, brokerResource, cleanBrokerRequest, vendorError, vendorUserId } from '../services/broker.js';

const VENDOR_TIMEOUT_MS = 10 * 60_000;

/**
 * Who may call which model. The scope models:invoke (a dashboard session, an API key or
 * connected app holding it, or a device grant for dba:models:invoke with no resources) reaches
 * every model. A device grant whose resources name models (e.g. "claude/claude-haiku-*") reaches
 * only those: the route is declared AUTHENTICATED because its access depends on the request's
 * model, which the router's scope check does not see.
 */
function requireModelGrant(auth, family, model) {
  if (canAccess(auth, BROKER_SCOPE)) return;
  assert(auth.device?.dba, 'insufficient_scope', `Credential does not allow this operation (scope ${BROKER_SCOPE})`, 403);
  const result = evaluateGrants(auth.device.payload.grants, { now: Math.floor(Date.now() / 1000), action: `dba:${BROKER_SCOPE}`, resource: brokerResource(family, model), location: auth.device.location, online: true, attestation: auth.device.payload.device?.attestation });
  const ok = result.results.some(r => r.ok && !r.online?.uses && !r.online?.step_up && !r.online?.gates && !r.online?.gate_policy);
  assert(ok, 'model_not_granted', `This credential may not call ${brokerResource(family, model)}; its grant's resources name the models it may use`, 403);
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
  const { model, link, body } = cleanBrokerRequest(family, input);
  requireModelGrant(auth, family, model);
  const paid = await rpc(env.ACCOUNTS, auth.account, 'broker-token', { family, link, price: price('broker_fee') });
  const spec = FAMILIES[family].routes[paid.provider];
  const prepare = FAMILIES[family].prepare;
  const sent = prepare ? prepare(body, { safetyIdentifier: await vendorUserId(env.TOKEN_SIGNING_KEY, FAMILIES[family].vendor, auth.account) }) : body;
  let response;
  try {
    response = await (env.PROVIDER_FETCH || fetch)(spec.url(paid, sent), { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(VENDOR_TIMEOUT_MS), headers: { ...spec.headers(paid.access_token, request), 'Content-Type': 'application/json' }, body: JSON.stringify(spec.body(sent)) });
  } catch {
    assert(false, `${paid.provider}_unreachable`, `${paid.provider} could not be reached`, 502);
  }
  const dba = { 'DBA-Payer': 'link', 'DBA-Link': paid.link, 'DBA-Cost-Microdollars': String(paid.cost_microdollars), 'Cache-Control': 'no-store' };
  if (!response.ok) {
    const error = vendorError(paid.provider, response.status, (await response.text()).slice(0, 8192));
    return new Response(JSON.stringify(error.body), { status: error.status, headers: { ...dba, 'Content-Type': 'application/json' } });
  }
  return new Response(response.body, { status: response.status, headers: { ...dba, 'Content-Type': response.headers.get('Content-Type') || 'application/json' } });
}

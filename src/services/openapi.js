import { SUMMARIES } from './openapi-summaries.js';
import { LINK_SUMMARIES } from './openapi-link-summaries.js';
import { BROKER_SUMMARIES } from './openapi-broker-summaries.js';
import { LINK_ADAPTERS } from '../providers/links/index.js';
import { PAIRING_BODIES, PAIRING_SUMMARIES } from './openapi-pairing.js';
import { serviceCircle, serviceCircleStatusBody } from './openapi-circles.js';
import { PUBLIC, SESSION, DEVICE, AUTHENTICATED } from '../auth/scopes.js';
import { DAY_SECONDS, HOUR_SECONDS } from '../utils/time.js';

const money = { type: 'integer', minimum: 0, description: 'Integer micro-dollars (1 USD = 1,000,000).' };
const jws = { type: 'string', description: 'Compact JWS (ES256).' };
const grant = { $ref: '#/components/schemas/Grant' };
const approvalWindow = { type: 'integer', minimum: 1, maximum: 4 * DAY_SECONDS, default: 900, description: 'Pending approval window: defaults to 15 minutes, up to 96 hours. Does not extend credential or confirmation validity.' };
export const BODIES = {
  'audience-setup': { type: 'object', properties: { preview: { type: 'boolean', description: 'Say what would happen; change nothing.' }, digest: { type: 'string', description: 'From an outcome of review: apply exactly those changes.' } } },
  confirm: { type: 'object', properties: { approval_timeout_seconds: approvalWindow } },
  'revoke-app': { type: 'object', required: ['name', 'origin'], properties: { name: { type: 'string', maxLength: 100 }, origin: { type: 'string', format: 'uri' }, reason: { type: 'string' } } },
  joined: { type: 'object', properties: { thresholds: { type: 'object', additionalProperties: { type: 'integer', minimum: 0 }, description: 'PATCH: per-site low balance thresholds (µ$); empty disables alerts.' }, sites: { type: 'array', minItems: 1, maxItems: 4, uniqueItems: true, items: { enum: ['hashbin.org', 'cronly.org', 'subetha.us', 'tally.devicebasedauth.org'] } } } },
  'joined-events': { type: 'object', required: ['topic', 'sources', 'budget_microdollars_per_month'], properties: { topic: { type: 'string', description: 'One exact subetha topic: @me/<name>, @<handle>/<name> or t_<26 base32>.' }, sources: { type: 'object', description: 'Source site → event types it may send (spec/site-events.md).', additionalProperties: { type: 'array', items: { type: 'string' } } }, budget_microdollars_per_month: { type: 'integer', minimum: 10000, maximum: 100000000, multipleOf: 10000 } } },
  'joined-event-token': { type: 'object', required: ['account', 'source'], properties: { account: { type: 'string', description: 'The consenting devicebasedauth.org account (from the site\'s link).' }, source: { enum: ['hashbin.org', 'cronly.org', 'subetha.us'] } } },
  'enroll-start': { type: 'object', required: ['request'], properties: { approval_timeout_seconds: approvalWindow, request: { ...jws, description: 'JWS, header {typ:"dba-enroll+jwt", alg:"ES256", jwk}, payload {iat, aud[], grants[], manifest? (inline dba_app:1 object or requested_by + /.well-known/dba-app.json URL; supplies aud and grants), device{name,kind,key_protection}, lifetime_seconds?, confirm? {every_s (whole hours), timeout_s? (whole minutes), on_timeout?: "deny"|"allow", gates?: [gate ids or kinds such as "webauthn"]} (periodic confirmation this request proposes; the approval page fills it in, and the owner chooses the gate and may change or remove it), return_origin?, requested_account? (broker link account; only that owner can approve), revocation_observers? (at most the requesting first-party job/webhook broker; notifications only, no added authority), requested_by? (the web page origin that asked through the embeddable frame; shown on the approval page), attestation?{format:"android-key", challenge, x5c[] (base64 DER, leaf first)} or {format:"apple-appattest", challenge, app_id:"TEAMID.bundle.id", key_id (base64), object (base64 attestation object; clientDataHash = SHA-256("<challenge>.<JWK thumbprint>"))}}.' } } },
  'enroll-describe': { type: 'object', required: ['request'], properties: { request: { type: 'string', description: 'The enr_… ticket from the approval URL fragment.' } } },
  'enroll-approve': { type: 'object', required: ['request'], properties: { budget_usd_per_month: { type: 'number', minimum: 0 }, app_budget_action: { enum: ['revoke', 'unconfirm'] }, app_budget_interval_seconds: { enum: [HOUR_SECONDS, DAY_SECONDS] }, request: { type: 'string' }, device_name: { type: 'string' }, aud: { type: 'array', items: { type: 'string' } }, grants: { type: 'array', items: grant }, lifetime_seconds: { type: 'integer' } } },
  'enroll-redeem': { type: 'object', required: ['request', 'enrollment_token'], properties: { request: jws, enrollment_token: { type: 'string', description: 'dbae_… token from POST /api/v1/enrollment-tokens.' } } },
  'enrollment-tokens': { type: 'object', required: ['aud', 'grants'], properties: { name: { type: 'string' }, aud: { type: 'array', items: { type: 'string' } }, grants: { type: 'array', items: grant }, lifetime_seconds: { type: 'integer' }, max_uses: { type: 'integer', minimum: 1, maximum: 10000 }, expires_in_days: { type: 'number', exclusiveMinimum: 0, maximum: 90 } } },
  'enroll-readiness': { type: 'object', required: ['request'], properties: { request: { type: 'string', description: 'The enr_… ticket.' }, grants: { type: 'array', items: grant, description: 'As they would be approved, when edited.' }, aud: { type: 'array', items: { type: 'string' } }, lifetime_seconds: { type: 'integer' } } },
  'enroll-deny': { type: 'object', required: ['request'], properties: { request: { type: 'string' } } },
  'credentials-create': { type: 'object', required: ['public_jwk', 'aud', 'grants'], properties: { public_jwk: { type: 'object', description: 'P-256 public JWK.' }, aud: { type: 'array', items: { type: 'string' } }, grants: { type: 'array', items: grant }, device: { type: 'object', properties: { name: { type: 'string' }, kind: { type: 'string' }, key_protection: { type: 'string' } } }, lifetime_seconds: { type: 'integer', minimum: 300, maximum: 400 * DAY_SECONDS } } },
  renew: { type: 'object', properties: { new_key_proof: { ...jws, description: 'Optional, for rotation: JWS typ dba-rotate+jwt over {cid, iat}, signed by the new key, its jwk in the header.' } } },
  certificate: { type: 'object', properties: { lifetime_seconds: { type: 'integer', minimum: 300, maximum: DAY_SECONDS } } },
  token: { type: 'object', required: ['audience'], properties: { audience: { type: 'string' } } },
  authorize: { type: 'object', required: ['credential', 'audience', 'action'], properties: { service_circle: serviceCircle, credential: jws, proof: { ...jws, description: 'The DPoP proof the device sent you (required for device credentials).' }, request: { type: 'object', properties: { method: { type: 'string' }, url: { type: 'string' } } }, audience: { type: 'string' }, action: { type: 'string' }, resource: { type: 'string' }, context: { type: 'object', properties: { network: { type: 'object', properties: { country: { type: 'string' }, region: { type: 'string' }, lat: { type: 'number' }, lon: { type: 'number' }, ip: { type: 'string' } } } } } } },
  inspect: { type: 'object', required: ['credential'], properties: { credential: jws, audience: { type: 'string' }, check: { type: 'object', properties: { action: { type: 'string' }, resource: { type: 'string' }, now: { type: 'integer' }, location: { type: 'object' }, online: { type: 'boolean' } } } } },
  'revoke-all': { type: 'object', required: ['confirm'], properties: { confirm: { const: 'revoke-all' }, audience: { type: 'string' }, reason: { type: 'string' } } },
  'account-settings': { type: 'object', properties: { max_issues_per_day: { type: 'integer', minimum: 1, maximum: 100000 }, max_renewals_per_credential_per_month: { type: ['integer', 'null'], minimum: 1, maximum: 100000 }, security_email: { type: 'string', enum: ['off', 'sensitive', 'all'] }, require_zdr: { type: 'boolean', description: 'When true, refuses Claude Linked billing so Claude calls stay in your own Anthropic organization via a workload link.' } } },
  'push-subscriptions': { type: 'object', required: ['subscription'], properties: { name: { type: 'string', maxLength: 64 }, subscription: { type: 'object', required: ['endpoint', 'keys'], description: 'PushSubscription.toJSON() from the browser.', properties: { endpoint: { type: 'string', format: 'uri' }, keys: { type: 'object', required: ['p256dh', 'auth'], properties: { p256dh: { type: 'string' }, auth: { type: 'string' } } } } } } },
  keys: { type: 'object', required: ['scopes'], properties: { name: { type: 'string' }, scopes: { type: 'array', items: { type: 'string' } }, audiences: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' }, description: 'The only sites the key may act for, by hostname; you must own them. The key can then hold only authorize and events:issue. Left out: every site you own.' } } },
  signup: { type: 'object', required: ['request', 'credit_cents', 'accept_terms'], properties: { request: { ...jws, description: 'A dba-enroll+jwt signed by the new key (as for POST /api/v1/enrollments); aud and grants may be left out and are ignored: a sign-up always makes a dashboard device (dba:session).' }, credit_cents: { type: 'integer', minimum: 500, maximum: 2000, description: 'First deposit in cents ($5–$20 in an account\'s first week).' }, accept_terms: { type: 'boolean', const: true } } },
  'signup-complete': { type: 'object', required: ['ticket'], properties: { ticket: { type: 'string', description: 'The sup_… ticket from POST /api/v1/signup.' } } },
  'dev-signup-paid': { type: 'object', required: ['ticket'], properties: { ticket: { type: 'string' } } },
  'recover-email-link': { type: 'object', required: ['token'], properties: { token: { type: 'string' } } },
  'account-email': { type: 'object', required: ['email'], properties: { email: { type: 'string', format: 'email' } } },
  'email-verify': { type: 'object', required: ['token'], properties: { token: { type: 'string' } } },
  'clerk-link': { type: 'object', required: ['session_token'], properties: { session_token: { type: 'string', description: 'The Clerk session token of the sign-in to link (from Clerk\'s browser SDK after signing in).' }, leave: { type: 'boolean', description: 'true: the sign-in may leave an account of its own that was used; nothing in that account moves.' } } },
  'identity-link-sign-in': { type: 'object', required: ['provider'], properties: { provider: { enum: ['google', 'github'] }, session_token: { type: 'string', description: 'The session token of a sign-in made just now with the account to link; omit to link the one that already opens this account.' } } },
  recover: { type: 'object', required: ['request'], properties: { account: { type: 'string' }, email: { type: 'string', format: 'email' }, via: { enum: ['code', 'gate', 'email'] }, code: { type: 'string', maxLength: 40 }, request: jws } },
  'recover-complete': { type: 'object', required: ['ticket'], properties: { ticket: { type: 'string', description: 'The rcv_… ticket from POST /api/v1/recover with via gate.' } } },
  'account-recovery': { type: 'object', properties: { acknowledge_no_recovery: { const: true }, cancel_email_recovery: { type: 'string' } } },
  links: { type: 'object', properties: { provider: { enum: Object.keys(LINK_ADAPTERS) }, name: { type: 'string', maxLength: 100 }, monthly_cap_microdollars: { type: ['integer', 'null'], minimum: 1, maximum: 1000000000, description: 'Monthly DBA token and broker fee cap (UTC); null or absent: unlimited. Vendor usage is separate. PATCH changes only this field, without resetting spend.' }, kinds: { type: 'array', items: { type: 'string' } }, operations: { type: 'array', items: { type: 'string' } }, target: { type: 'object', description: 'google: { project_number, pool_id, provider_id, service_account?, project_id?, region? }; microsoft: { tenant_id, client_id, subscription_id? }; anthropic: { organization_id, workspace_id?, federation_rule_id? } (POST …/verify also takes { federation_rule_id }, once, since the rule names the link\'s subject); openai: { identity_provider_id, service_account_id }.' }, operation: { type: 'string', description: 'POST …/token: the operation to get a token for.' } } },
  'trust-policies': { type: 'object', required: ['kind', 'name', 'match', 'aud', 'grants'], properties: { kind: { enum: ['github', 'google', 'entra'] }, name: { type: 'string', maxLength: 100 }, match: { type: 'object' }, aud: { type: 'array', items: { type: 'string' } }, grants: { type: 'array', items: grant }, token_lifetime_s: { type: 'integer', minimum: 300, maximum: HOUR_SECONDS }, bearer_allowed: { type: 'boolean', default: false } } },
  'workload-token': { type: 'object', required: ['grant_type', 'subject_token_type', 'subject_token', 'policy', 'public_jwk'], properties: { grant_type: { const: 'urn:ietf:params:oauth:grant-type:token-exchange' }, subject_token_type: { const: 'urn:ietf:params:oauth:token-type:jwt' }, subject_token: { type: 'string' }, policy: { type: 'string', pattern: '^wtp_[0-9A-Z]{16}$' }, public_jwk: { type: 'object', description: 'P-256 public JWK of a key generated in the workload.' }, lifetime_seconds: { type: 'integer', minimum: 300, maximum: HOUR_SECONDS } } },
  'session-reverify': { type: 'object', properties: { gate: { type: 'string' }, entry: { type: 'integer', minimum: 0 }, totp: { type: 'object', properties: { code: { type: 'string' } } }, webauthn: { type: 'object' }, session_token: { type: 'string', description: 'Instead of a gate: the Clerk session token of a Google or GitHub sign-in to this account made in the last 10 minutes.' } } }
};
Object.assign(BODIES, PAIRING_BODIES);
BODIES['service-circle-bind'] = BODIES.authorize;
BODIES['service-circle-status'] = serviceCircleStatusBody;

/** Who may call, where that is narrower or wider than the document's own `security` (every kind of sign-in), which the rest inherit. */
const SECURITY = { [PUBLIC]: [], [SESSION]: [{ Session: [] }, { DeviceCredential: [] }], [DEVICE]: [{ DeviceCredential: [] }] };

const ERROR_RESPONSES = {
  401: { description: 'Missing or invalid credential', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  402: { description: 'Insufficient balance or spending limit reached', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
  Error: { description: 'Error (400 invalid request, 403 not allowed, 404 not found, 409 conflict, 429 rate limited, 503 unavailable)', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } }
};

const SUCCESS = { description: 'Success. Every JSON response includes cost_microdollars.', content: { 'application/json': { schema: { type: 'object', properties: { cost_microdollars: money } } } } };

/**
 * Every route summary source, keyed by route handler name: a string, or a function of the route
 * for handlers whose routes differ (by method, path or family). A route's own `summary` wins.
 */
export const SUMMARY_SOURCES = (() => {
  const merged = {};
  for (const map of [SUMMARIES, LINK_SUMMARIES, BROKER_SUMMARIES, PAIRING_SUMMARIES]) for (const [name, source] of Object.entries(map)) {
    if (Object.hasOwn(merged, name)) throw new Error(`OpenAPI summary for ${name} is declared twice`);
    merged[name] = source;
  }
  return merged;
})();

/** The summary of one route, or undefined when none is declared (src/services/openapi.test.js). */
function declaredSummary(route) {
  if (route.summary) return route.summary;
  const source = Object.hasOwn(SUMMARY_SOURCES, route.handler) ? SUMMARY_SOURCES[route.handler] : undefined;
  return typeof source === 'function' ? source(route) : source;
}

/** A component and its references are shorter than the copies from this many operations on. */
const SHARED_PARAMETER_USES = 4;

/**
 * One copy of each request body that several operations take: it becomes a component named after
 * its handler, and the operations refer to it, keeping the file under its size limit.
 */
function shareBodies(paths) {
  const uses = new Map();
  for (const operation of Object.values(paths).flatMap(Object.values)) {
    const content = operation.requestBody?.content['application/json'];
    if (content) uses.set(content.schema, [...uses.get(content.schema) ?? [], content]);
  }
  const schemas = {};
  for (const [handler, body] of Object.entries(BODIES)) {
    const users = uses.get(body) ?? [];
    if (users.length < 2) continue;
    const name = `${handler.replace(/(?:^|-)([a-z])/g, (_, letter) => letter.toUpperCase())}Request`;
    schemas[name] = body;
    for (const content of users) content.schema = { $ref: `#/components/schemas/${name}` };
    uses.delete(body);
  }
  return schemas;
}

/**
 * One copy of each parameter many operations take (an `id` in the path): it becomes a component
 * named after it, and the operations refer to it, as shareBodies does for request bodies.
 */
function shareParameters(paths) {
  const uses = new Map();
  for (const { parameters = [] } of Object.values(paths).flatMap(Object.values)) {
    parameters.forEach((parameter, i) => {
      if (parameter.$ref) return;
      const text = JSON.stringify(parameter);
      uses.set(text, [...uses.get(text) ?? [], refer => { parameters[i] = refer; }]);
    });
  }
  const shared = {};
  for (const [text, users] of uses) {
    const parameter = JSON.parse(text);
    // Two different parameters may have one name; the first many operations share is the component.
    if (users.length < SHARED_PARAMETER_USES || Object.hasOwn(shared, parameter.name)) continue;
    shared[parameter.name] = parameter;
    for (const use of users) use({ $ref: `#/components/parameters/${parameter.name}` });
  }
  return shared;
}

/** OpenAPI 3.1 generated from the only dispatch table (frontend/openapi.json is checked for drift). */
export function openapi(routes) {
  const paths = {};
  for (const route of routes) {
    if (route.path.startsWith('/webhooks/')) continue;
    const path = route.path.replace(/[:*]([a-z_]+)/g, '{$1}');
    const operation = {
      operationId: `${route.method.toLowerCase()}${route.path.replace(/[^a-z0-9]+/gi, '_')}`.replace(/_$/, ''), summary: declaredSummary(route) || route.handler,
      'x-access': route.access, ...(SECURITY[route.access] ? { security: SECURITY[route.access] } : {}),
      parameters: [...route.path.matchAll(/[:*]([a-z_]+)/g)].map(([, name]) => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
      responses: {
        // The success and error answers are the same everywhere: shared components keep the file small.
        200: { $ref: `#/components/responses/${route.billable ? 'Billed' : 'OK'}` },
        ...(route.access !== PUBLIC ? { 401: { $ref: '#/components/responses/E401' } } : {}),
        ...(route.billable ? { 402: { $ref: '#/components/responses/E402' } } : {}),
        default: { $ref: '#/components/responses/Error' }
      }
    };
    if (route.access !== AUTHENTICATED && !SECURITY[route.access]) operation.description = `Requires scope \`${route.access}\` (API key), a signed-in session, or a device credential with \`dba:${route.access}\`.`;
    // Shared parameters are references, like the responses: one copy keeps the file small.
    if (route.idempotent) operation.parameters.push({ $ref: '#/components/parameters/IdempotencyKey' });
    const body = Object.hasOwn(BODIES, route.handler) ? BODIES[route.handler] : undefined;
    if (body && route.method !== 'GET' && route.method !== 'DELETE') operation.requestBody = { required: !route.bodyOptional, content: { 'application/json': { schema: body } } };
    if (route.billable) {
      operation.parameters.push({ $ref: '#/components/parameters/DryRun' });
      operation['x-billable'] = route.billable;
    }
    // Query parameters are declared on the route (`query`: OpenAPI parameter objects).
    if (route.query) operation.parameters.push(...route.query);
    if (!operation.parameters.length) delete operation.parameters;
    (paths[path] ||= {})[route.method.toLowerCase()] = operation;
  }
  const shared = shareBodies(paths);
  const parameters = shareParameters(paths);
  return {
    openapi: '3.1.0',
    info: { title: 'devicebasedauth.org API', version: '1.0.0', description: 'Revocable, device-bound credentials. Prepaid, no subscription; prices in integer micro-dollars. Any authenticated request may name the one account it is for in a `DBA-Account` header; a caller signed in to another is refused (409 account_mismatch). Credential format: https://github.com/curtcox/device-based-auth/blob/main/spec/credential.md' },
    // Scoped routes, and those for anyone signed in, inherit this; the others say who may call them (an empty list: anyone).
    security: [{ ApiKey: [] }, { Session: [] }, { DeviceCredential: [] }],
    // Relative, so the same document describes any instance that serves it (PRINCIPLES.md §3.3.4).
    servers: [{ url: '/' }], paths,
    components: {
      parameters: {
        ...parameters,
        DryRun: { name: 'dry_run', in: 'query', schema: { enum: ['1'] }, description: "1: only quote the price (the operation's x-billable op) and, for callers with account:read, the balance and whether it suffices. Nothing else happens." },
        IdempotencyKey: { name: 'Idempotency-Key', in: 'header', schema: { type: 'string', minLength: 1, maxLength: 128, pattern: '^[\\x21-\\x7e]+$' }, description: 'Retrying with the same key returns what the first request made, charged once. The same key with a different request is refused (422 idempotency_key_reused). Keys are per account.' }
      },
      responses: {
        OK: SUCCESS,
        Billed: { ...SUCCESS, headers: { 'X-DBA-Cost-Microdollars': { schema: money }, 'X-DBA-Balance-Microdollars': { schema: money, description: 'Remaining balance; only for callers with account:read.' } } },
        E401: ERROR_RESPONSES[401],
        E402: ERROR_RESPONSES[402],
        Error: ERROR_RESPONSES.Error
      },
      securitySchemes: {
        ApiKey: { type: 'apiKey', in: 'header', name: 'Authorization', description: '"ApiKey dbak_…" — scoped account key.' },
        Session: { type: 'http', scheme: 'bearer', bearerFormat: 'Clerk session JWT (the dashboard).' },
        DeviceCredential: { type: 'apiKey', in: 'header', name: 'Authorization', description: '"DBA <credential>" plus a "DPoP: <proof>" header signed by the device key (RFC 9449).' }
      },
      schemas: {
        ...shared,
        Error: { type: 'object', required: ['error', 'code'], properties: { error: { type: 'string' }, code: { type: 'string' } } },
        Grant: { type: 'object', required: ['actions'], additionalProperties: false, description: 'See spec/evaluation.md.', properties: {
          actions: { type: 'array', items: { type: 'string', pattern: '^[a-z0-9-]{1,32}(:[a-z0-9_.-]{1,64})*:([a-z0-9_.-]{1,64}|\\*)$' } }, resources: { type: 'array', items: { type: 'string' } },
          when: { type: 'object', properties: { tz: { type: 'string' }, windows: { type: 'array', items: { type: 'object', properties: { days: { type: 'array', items: { enum: ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'] } }, from: { type: 'string' }, to: { type: 'string' } } } }, lists: { type: 'array', maxItems: 8, description: 'Named hours lists (hrl_…)', items: { type: 'object', properties: { id: { type: 'string' }, uri: { type: 'string' } } } }, not_before: { type: 'integer' }, not_after: { type: 'integer' } } },
          where: { type: 'object', properties: { source: { enum: ['network', 'device', 'both'] }, countries: { type: 'array', items: { type: 'string' } }, regions: { type: 'array', items: { type: 'string' } }, areas: { type: 'array', items: { type: 'object', description: 'A circle (lat, lon, radius_m) or a polygon of 3–64 corners', properties: { lat: { type: 'number' }, lon: { type: 'number' }, radius_m: { type: 'number' }, polygon: { type: 'array', minItems: 3, maxItems: 64, items: { type: 'object', properties: { lat: { type: 'number' }, lon: { type: 'number' } } } } } } }, lists: { type: 'array', maxItems: 8, description: 'Named area lists (arl_…)', items: { type: 'object', properties: { id: { type: 'string' }, uri: { type: 'string' } } } }, networks: { type: 'array', items: { type: 'string' } } } },
          limits: { type: 'object', properties: { uses: { type: 'object', properties: { count: { type: 'integer' }, per: { enum: ['minute', 'hour', 'day', 'month', 'total'] } } }, spend_usd_per_month: { type: 'number' } } },
          require: { type: 'object', properties: { online: { type: 'boolean' }, step_up: { type: 'boolean' } } }
        } }
      }
    }
  };
}

/**
 * The spec as written to frontend/openapi.json: an operation whose long summary repeats an earlier
 * one's (routes sharing a handler) says "See `METHOD /path`." and names that operation in
 * x-summary-of, as llms-full.txt does, keeping the file under its size limit. expandSummaries
 * undoes it (the docs build renders every operation's summary in full).
 */
export function compactSummaries(spec) {
  const out = structuredClone(spec);
  const seen = new Map();
  for (const [path, operations] of Object.entries(out.paths)) {
    for (const [method, op] of Object.entries(operations)) {
      if (op.summary.length <= 80) continue;
      const prior = seen.get(op.summary);
      if (!prior) { seen.set(op.summary, { id: op.operationId, label: `${method.toUpperCase()} ${path}` }); continue; }
      op.summary = `See \`${prior.label}\`.`;
      op['x-summary-of'] = prior.id;
    }
  }
  return out;
}

/** The full summaries back in a spec written by compactSummaries. */
export function expandSummaries(spec) {
  const out = structuredClone(spec);
  const operations = Object.values(out.paths).flatMap(Object.values);
  const byId = new Map(operations.map(op => [op.operationId, op]));
  for (const op of operations) {
    if (!op['x-summary-of']) continue;
    op.summary = byId.get(op['x-summary-of']).summary;
    delete op['x-summary-of'];
  }
  return out;
}

/**
 * Agent traffic (task B17 VX13; OA §13.3, GO §15.3): an agent browser (ChatGPT agent, Google's
 * agents) may read and use a signed-in session, but the sensitive actions stay with the person on
 * their own device, and deposits an agent starts are capped per day and announced at once.
 *
 * Refusing needs no proof of which agent it is: a request that carries Web Bot Auth headers
 * (Signature-Agent, or a Signature-Input tagged web-bot-auth) or that Cloudflare marks as a
 * verified bot is treated as an agent, whether or not its signature verifies, so nothing is
 * fetched to refuse. The agent's name is the one it claims, used only in messages and audit rows.
 * Unsigned agents look like any browser and are not caught here.
 */
import { assert } from '../utils/errors.js';
import { KNOWN_AGENTS } from '../../packages/verify/src/web-bot-auth.js';
import { runVia } from '../utils/request-context.js';

const V1 = '/api/v1';

/**
 * Routes refused to agents (method and declared path, as in API_ROUTES): approving gates,
 * enrollments, sign-ins and consents; issuing dba:* credentials; creating API or agent keys;
 * linking providers and trusting issuers; changing gates, recovery, notices or account settings.
 */
export const SENSITIVE_ROUTES = Object.freeze(new Set([
  `POST ${V1}/enrollments/approve`, `POST ${V1}/enrollment-tokens`, `POST ${V1}/joined`, `POST ${V1}/credentials`,
  `POST ${V1}/step-ups/:id/approve`, `POST ${V1}/gate-requests/:id/answer`, `POST ${V1}/gate-links/:token/answer`,
  `POST ${V1}/group-invites/:id/answer`, `POST ${V1}/session/confirm`, `POST ${V1}/session/recover`, `POST ${V1}/session/reverify`,
  `POST ${V1}/keys`, `POST ${V1}/agent-keys`, `POST ${V1}/agent-keys/:cid/renew`,
  `POST ${V1}/links`, `PATCH ${V1}/links/:id`, `POST ${V1}/links/:id/verify`, `POST ${V1}/workload/trust-policies`, `POST ${V1}/assertion-issuers`, `PUT ${V1}/ema/issuer`,
  `POST ${V1}/claude/linked-billing/start`, `POST ${V1}/claude/linked-billing/finish`, `DELETE ${V1}/claude/linked-billing`,
  `POST ${V1}/openai/webhooks`, `DELETE ${V1}/openai/webhooks/:id`, `POST ${V1}/entra-mfa/complete`,
  `POST ${V1}/github/installations`, `DELETE ${V1}/github/installations/:id`, `POST ${V1}/github/routes`, `DELETE ${V1}/github/routes/:id`,
  `POST ${V1}/microsoft/installations`, `DELETE ${V1}/microsoft/installations/:id`, `POST ${V1}/microsoft/routes`, `DELETE ${V1}/microsoft/routes/:id`,
  `POST ${V1}/google/installations`, `DELETE ${V1}/google/installations/:id`, `POST ${V1}/google/routes`, `DELETE ${V1}/google/routes/:id`,
  `POST ${V1}/audiences`, `PATCH ${V1}/audiences/:name`, `POST ${V1}/audience-takeovers/:name`, `POST ${V1}/audience-takeovers/:name/allow`,
  `POST ${V1}/audience-delegates/:name`, `POST ${V1}/audience-delegates/:name/accept`,
  `POST ${V1}/gates`, `POST ${V1}/gates/:id/activate`, `DELETE ${V1}/gates/:id`, `PUT ${V1}/settings/sign-in-gates`,
  `POST ${V1}/settings/recovery-codes`, `POST ${V1}/account/recovery`, `POST ${V1}/account/email`, `DELETE ${V1}/account/email`,
  `POST ${V1}/account/clerk-link`, `DELETE ${V1}/account/clerk-link`, `DELETE ${V1}/account/clerk-link/:id`, `PATCH ${V1}/account/settings`,
  `POST ${V1}/push-subscriptions`, `DELETE ${V1}/push-subscriptions/:id`,
  `POST ${V1}/recover`, `POST ${V1}/recover/complete`, `POST ${V1}/recover/email-link`,
  'POST /oauth/authorize'
]));


/**
 * Whether the request comes from an agent browser: { agent, name } with `agent` the claimed
 * Signature-Agent origin when it is a known agent (else null), or null for ordinary traffic.
 */
export function agentOf(request) {
  const raw = request.headers.get('signature-agent');
  const tagged = /;\s*tag="web-bot-auth"/.test(request.headers.get('signature-input') || '');
  const category = request.cf?.verifiedBotCategory;
  if (raw === null && !tagged && !category) return null;
  const claimed = /"(https:\/\/[^"]{1,200})"/.exec(raw || '')?.[1];
  const agent = claimed && Object.hasOwn(KNOWN_AGENTS, claimed) ? claimed : null;
  return { agent, name: agent ? KNOWN_AGENTS[agent].name : 'an agent browser' };
}

/** Run a request's handling with the agent's name as `via`, so audit rows record it. */
export const withAgent = (request, fn) => runVia(agentOf(request)?.name, fn);

/** Refuse a sensitive route to agent traffic: 403 agent_not_allowed. */
export function refuseSensitiveToAgents(route, request) {
  if (!SENSITIVE_ROUTES.has(`${route.method} ${route.path}`)) return;
  const agent = agentOf(request);
  assert(!agent, 'agent_not_allowed', 'This is a sensitive action: do it yourself on your own device, not through an agent browser', 403, agent ? { agent: agent.agent } : {});
}

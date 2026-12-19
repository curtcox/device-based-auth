import { PUBLIC } from '../auth/scopes.js';
import { audienceSetup } from './audience-setup.js';
import { audiences, audienceUsage, audienceWebhookTest, audienceDomainProof } from './audiences.js';

const V1 = '/api/v1';

export const AUDIENCE_ROUTES = [
  { method: 'GET', path: `${V1}/audiences`, access: PUBLIC, handler: 'audiences' },
  { method: 'GET', path: `${V1}/audiences/:name`, access: PUBLIC, handler: 'audiences' },
  { method: 'GET', path: `${V1}/audiences/:name/usage`, access: 'audiences:read', resource: 'name', handler: 'audience-usage' },
  // A device's grant may name the audiences it may write (done/staged_provisioning.md SP1): POST
  // carries the name in its body, the other routes in the path.
  { method: 'POST', path: `${V1}/audiences`, access: 'audiences:write', bodyResource: 'name', handler: 'audiences', billable: 'audience' },
  { method: 'PATCH', path: `${V1}/audiences/:name`, access: 'audiences:write', resource: 'name', handler: 'audiences', billable: 'audience' },
  { method: 'POST', path: `${V1}/audiences/:name/domain-proof`, access: 'audiences:write', resource: 'name', handler: 'audience-domain-proof', free: true, noStore: true },
  { method: 'POST', path: `${V1}/audiences/:name/domain-proof/verify`, access: 'audiences:write', resource: 'name', handler: 'audience-domain-proof-verify', billable: 'read', noStore: true },
  { method: 'POST', path: `${V1}/audiences/:name/setup`, access: 'audiences:write', resource: 'name', handler: 'audience-setup', billable: 'audience', noStore: true },
  { method: 'POST', path: `${V1}/audiences/:name/webhook-test`, access: 'audiences:write', resource: 'name', handler: 'audience-webhook-test' },
];

/** Run the handler of an audience route. */
export function audienceRoute(route, request, env, auth) {
  switch (route.handler) {
    case 'audience-usage': return audienceUsage(route, request, env, auth);
    case 'audience-webhook-test': return audienceWebhookTest(route, request, env, auth);
    case 'audience-setup': return audienceSetup(route, request, env, auth);
    case 'audience-domain-proof':
    case 'audience-domain-proof-verify': return audienceDomainProof(route, env, auth);
    default: return audiences(route, request, env, auth);
  }
}

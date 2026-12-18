import { PUBLIC } from '../auth/scopes.js';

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
  { method: 'POST', path: `${V1}/audiences/:name/webhook-test`, access: 'audiences:write', resource: 'name', handler: 'audience-webhook-test' },
];

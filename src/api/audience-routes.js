import { PUBLIC } from '../auth/scopes.js';

const V1 = '/api/v1';

export const AUDIENCE_ROUTES = [
  { method: 'GET', path: `${V1}/audiences`, access: PUBLIC, handler: 'audiences' },
  { method: 'GET', path: `${V1}/audiences/:name`, access: PUBLIC, handler: 'audiences' },
  { method: 'GET', path: `${V1}/audiences/:name/usage`, access: 'audiences:read', handler: 'audience-usage' },
  { method: 'POST', path: `${V1}/audiences`, access: 'audiences:write', handler: 'audiences', billable: 'audience' },
  { method: 'PATCH', path: `${V1}/audiences/:name`, access: 'audiences:write', handler: 'audiences', billable: 'audience' },
  { method: 'POST', path: `${V1}/audiences/:name/domain-proof`, access: 'audiences:write', resource: 'name', handler: 'audience-domain-proof', free: true, noStore: true },
  { method: 'POST', path: `${V1}/audiences/:name/domain-proof/verify`, access: 'audiences:write', resource: 'name', handler: 'audience-domain-proof-verify', billable: 'read', noStore: true },
  { method: 'POST', path: `${V1}/audiences/:name/webhook-test`, access: 'audiences:write', handler: 'audience-webhook-test' },
];

import { PUBLIC, SESSION, DEVICE, AUTHENTICATED, DASHBOARD_OPEN, DASHBOARD_UNLOCKED } from '../auth/scopes.js';
import { deviceCertificateFor } from './certificates.js';
import { createCredential, listCredentials, getCredential, credentialDecisions, revokeCredential, revokeDevice, revokeApp, revokeAll, revokeSelf, renew, token, whoami, confirmCredential, unconfirmCredential } from './credentials.js';
import { authorize } from './authorize.js';
import { netTest } from './net-test.js';
import { rttSample } from './rtt.js';
import { dpopNonce } from './service-info.js';

const V1 = '/api/v1';

/**
 * Credentials, the devices that hold them, and what a device asks for with its own (tokens, certificates,
 * decisions), declared here and spread into API_ROUTES (src/index.js), the only dispatch table.
 */
export const CREDENTIAL_ROUTES = [
  { method: 'GET', path: `${V1}/whoami`, access: AUTHENTICATED, handler: 'whoami', dashboard: DASHBOARD_OPEN, siteKeys: true },
  { method: 'GET', path: `${V1}/credentials`, access: 'credentials:read', handler: 'credentials-list', query: ['status', 'audience', 'device', 'cursor'].map(name => ({ name, in: 'query', schema: { type: 'string' } })) },
  { method: 'POST', path: `${V1}/credentials`, access: 'credentials:issue', handler: 'credentials-create', billable: 'issue', idempotent: true },
  { method: 'GET', path: `${V1}/credentials/:cid`, access: 'credentials:read', handler: 'credentials-get' },
  { method: 'DELETE', path: `${V1}/credentials/:cid`, access: 'credentials:revoke', handler: 'revoke-credential', dashboard: DASHBOARD_UNLOCKED },
  { method: 'GET', path: `${V1}/credentials/:cid/budget`, access: SESSION, handler: 'app-budget-check', billable: 'app_budget_check' },
  { method: 'GET', path: `${V1}/credentials/:cid/decisions`, access: 'credentials:read', handler: 'credentials-decisions' },
  { method: 'POST', path: `${V1}/credentials/:cid/renew`, access: DEVICE, handler: 'renew', billable: 'renew', recovery: true, quote: 'renew' },
  { method: 'POST', path: `${V1}/credentials/:cid/confirm`, access: DEVICE, handler: 'confirm', billable: 'confirm', bodyOptional: true },
  { method: 'POST', path: `${V1}/credentials/:cid/unconfirm`, access: 'credentials:revoke', handler: 'unconfirm', dashboard: DASHBOARD_UNLOCKED },
  { method: 'GET', path: `${V1}/devices`, access: 'credentials:read', handler: 'devices-list' },
  { method: 'GET', path: `${V1}/devices/:id`, access: 'credentials:read', handler: 'devices-get' },
  { method: 'POST', path: `${V1}/devices/:id/revoke`, access: 'credentials:revoke', handler: 'revoke-device', dashboard: DASHBOARD_UNLOCKED },
  { method: 'POST', path: `${V1}/revoke-app`, access: 'credentials:revoke', handler: 'revoke-app' },
  { method: 'POST', path: `${V1}/revoke-all`, access: 'credentials:revoke', handler: 'revoke-all', dashboard: DASHBOARD_UNLOCKED },
  { method: 'POST', path: `${V1}/self/revoke`, access: DEVICE, handler: 'revoke-self', dashboard: DASHBOARD_UNLOCKED },
  { method: 'POST', path: `${V1}/token`, access: DEVICE, handler: 'token', billable: 'token' },
  { method: 'POST', path: `${V1}/dpop-nonce`, access: DEVICE, handler: 'dpop-nonce', free: true },
  { method: 'GET', path: `${V1}/net-test`, access: DEVICE, handler: 'net-test' },
  { method: 'POST', path: `${V1}/rtt`, access: PUBLIC, handler: 'rtt' },
  { method: 'POST', path: `${V1}/certificate`, access: DEVICE, handler: 'certificate', billable: 'token' },
  { method: 'POST', path: `${V1}/authorize`, access: 'authorize', bodyResource: 'audience', handler: 'authorize', billable: 'decision' },
  { method: 'GET', path: `${V1}/step-ups`, access: SESSION, handler: 'step-ups' },
  { method: 'POST', path: `${V1}/step-ups/:id/approve`, access: SESSION, handler: 'step-up-decide' },
  { method: 'POST', path: `${V1}/step-ups/:id/deny`, access: SESSION, handler: 'step-up-decide' }
];

/** Handlers of these routes, keyed by handler name. */
export const CREDENTIAL_HANDLERS = {
  whoami: (route, request, env, auth) => whoami(env, auth),
  'credentials-list': (route, request, env, auth) => listCredentials(request, env, auth),
  'credentials-create': (route, request, env, auth) => createCredential(request, env, auth),
  'credentials-get': (route, request, env, auth) => getCredential(route, env, auth),
  'credentials-decisions': (route, request, env, auth) => credentialDecisions(route, env, auth),
  'revoke-credential': revokeCredential,
  'revoke-device': revokeDevice,
  'revoke-app': revokeApp,
  'revoke-all': revokeAll,
  'revoke-self': (route, request, env, auth) => revokeSelf(env, auth),
  renew,
  confirm: confirmCredential,
  unconfirm: (route, request, env, auth) => unconfirmCredential(route, env, auth),
  token: (route, request, env, auth) => token(request, env, auth),
  certificate: (route, request, env, auth) => deviceCertificateFor(request, env, auth),
  'dpop-nonce': (route, request, env, auth) => dpopNonce(auth),
  'net-test': (route, request, env, auth) => netTest(request, env, auth),
  rtt: (route, request, env) => rttSample(request, env),
  authorize: (route, request, env, auth) => authorize(request, env, auth)
};

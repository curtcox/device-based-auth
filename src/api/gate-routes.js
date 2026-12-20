import { PUBLIC, SESSION, AUTHENTICATED, DASHBOARD_OPEN } from '../auth/scopes.js';

const V1 = '/api/v1';

/**
 * Gates, gate links, the dashboard's sign-in gate and gate requests (task B7), declared literally
 * here and spread into API_ROUTES (src/index.js), which stays the only dispatch table.
 */
export const GATE_ROUTES = [
  { method: 'GET', path: `${V1}/gates`, access: 'gates:read', handler: 'gates' },
  { method: 'POST', path: `${V1}/gates`, access: 'gates:write', handler: 'gates' },
  { method: 'GET', path: `${V1}/gates/:id`, access: 'gates:read', handler: 'gates', summary: 'One gate, and used_by: the live credentials (with the sites they are for) and the sign-in gates that name it. Read it before removing the gate: what could pass only through it is then refused.' },
  { method: 'POST', path: `${V1}/gates/:id/activate`, access: 'gates:write', handler: 'gates' },
  { method: 'POST', path: `${V1}/gates/:id/test`, access: 'gates:write', handler: 'gates' },
  { method: 'DELETE', path: `${V1}/gates/:id`, access: 'gates:write', handler: 'gates' },
  { method: 'GET', path: `${V1}/gate-links/:token`, access: PUBLIC, handler: 'gate-links', free: true },
  { method: 'POST', path: `${V1}/gate-links/:token/answer`, access: PUBLIC, handler: 'gate-links', free: true },
  { method: 'POST', path: `${V1}/gate-links/:token/callback`, access: PUBLIC, handler: 'gate-links', free: true },
  { method: 'GET', path: `${V1}/session`, access: SESSION, handler: 'dashboard-session', dashboard: DASHBOARD_OPEN },
  { method: 'POST', path: `${V1}/session/confirm`, access: SESSION, handler: 'dashboard-session', dashboard: DASHBOARD_OPEN },
  { method: 'POST', path: `${V1}/session/recover`, access: SESSION, handler: 'dashboard-session', dashboard: DASHBOARD_OPEN },
  { method: 'GET', path: `${V1}/session/confirmation`, access: SESSION, handler: 'session-confirmation' },
  { method: 'POST', path: `${V1}/session/reverify`, access: SESSION, handler: 'session-reverify' },
  { method: 'POST', path: `${V1}/settings/recovery-codes`, access: SESSION, handler: 'recovery-codes' },
  { method: 'GET', path: `${V1}/settings/sign-in-gates`, access: 'gates:read', handler: 'sign-in-gates' },
  { method: 'PUT', path: `${V1}/settings/sign-in-gates`, access: 'gates:write', handler: 'sign-in-gates' },
  { method: 'GET', path: `${V1}/gate-requests`, access: AUTHENTICATED, handler: 'gate-requests' },
  { method: 'GET', path: `${V1}/gate-requests/:id`, access: AUTHENTICATED, handler: 'gate-requests' },
  { method: 'POST', path: `${V1}/gate-requests/:id/answer`, access: AUTHENTICATED, handler: 'gate-requests' },
  { method: 'POST', path: `${V1}/gate-requests/:id/cancel`, access: AUTHENTICATED, handler: 'gate-requests' },
];

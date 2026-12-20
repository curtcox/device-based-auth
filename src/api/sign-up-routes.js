import { PUBLIC, SESSION } from '../auth/scopes.js';

const V1 = '/api/v1';

/**
 * Signing up, getting back into an account, and the email address and sign-in linked to it,
 * declared literally here and spread into API_ROUTES (src/index.js), the only dispatch table.
 */
export const SIGN_UP_ROUTES = [
  { method: 'POST', path: `${V1}/signup`, access: PUBLIC, handler: 'signup', free: true },
  { method: 'POST', path: `${V1}/signup/complete`, access: PUBLIC, handler: 'signup-complete', billable: 'issue' },
  { method: 'POST', path: `${V1}/dev/signup-paid`, access: PUBLIC, handler: 'dev-signup-paid' },
  { method: 'POST', path: `${V1}/recover`, access: PUBLIC, handler: 'recover' },
  { method: 'POST', path: `${V1}/recover/complete`, access: PUBLIC, handler: 'recover-complete' },
  { method: 'POST', path: `${V1}/recover/email-link`, access: PUBLIC, handler: 'recover-email-link' },
  { method: 'POST', path: `${V1}/account/email`, access: SESSION, handler: 'account-email' },
  { method: 'DELETE', path: `${V1}/account/email`, access: SESSION, handler: 'account-email' },
  { method: 'POST', path: `${V1}/account/email/verify`, access: PUBLIC, handler: 'email-verify' },
  { method: 'POST', path: `${V1}/account/clerk-link`, access: SESSION, handler: 'clerk-link' },
  { method: 'DELETE', path: `${V1}/account/clerk-link`, access: SESSION, handler: 'clerk-link' },
  { method: 'GET', path: `${V1}/account/recovery`, access: SESSION, handler: 'account-recovery' },
  { method: 'POST', path: `${V1}/account/recovery`, access: SESSION, handler: 'account-recovery' }
];

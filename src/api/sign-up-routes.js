import { PUBLIC, SESSION } from '../auth/scopes.js';
import { startSignup, completeSignup, devSignupPaid } from './signup.js';
import { recoverAccount, completeRecovery, confirmEmailRecovery, accountRecovery } from './recovery.js';
import { accountEmail, verifyEmail } from './email-address.js';
import { linkSignIn, openAccount, signInsHere, unlinkSignIn } from './clerk-link.js';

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
  { method: 'POST', path: `${V1}/account`, access: SESSION, handler: 'open-account', opens: true },
  { method: 'POST', path: `${V1}/account/email`, access: SESSION, handler: 'account-email' },
  { method: 'DELETE', path: `${V1}/account/email`, access: SESSION, handler: 'account-email' },
  { method: 'POST', path: `${V1}/account/email/verify`, access: PUBLIC, handler: 'email-verify' },
  { method: 'GET', path: `${V1}/account/clerk-link`, access: SESSION, handler: 'clerk-links' },
  { method: 'POST', path: `${V1}/account/clerk-link`, access: SESSION, handler: 'clerk-link' },
  { method: 'DELETE', path: `${V1}/account/clerk-link`, access: SESSION, handler: 'clerk-unlink' },
  { method: 'DELETE', path: `${V1}/account/clerk-link/:id`, access: SESSION, handler: 'clerk-unlink' },
  { method: 'GET', path: `${V1}/account/recovery`, access: SESSION, handler: 'account-recovery' },
  { method: 'POST', path: `${V1}/account/recovery`, access: SESSION, handler: 'account-recovery' }
];

export const SIGN_UP_HANDLERS = {
  signup: (route, request, env) => startSignup(request, env, new URL(request.url).searchParams.get('dry_run') === '1'),
  'signup-complete': (route, request, env) => completeSignup(request, env),
  'dev-signup-paid': (route, request, env) => devSignupPaid(request, env),
  recover: (route, request, env) => recoverAccount(request, env),
  'recover-complete': (route, request, env) => completeRecovery(request, env),
  'recover-email-link': (route, request, env) => confirmEmailRecovery(request, env),
  'account-email': (route, request, env, auth) => accountEmail(request, env, auth),
  'email-verify': (route, request, env) => verifyEmail(request, env),
  'open-account': (route, request, env, auth) => openAccount(auth),
  'clerk-links': (route, request, env, auth) => signInsHere(env, auth),
  'clerk-link': (route, request, env, auth) => linkSignIn(request, env, auth),
  'clerk-unlink': (route, request, env, auth) => unlinkSignIn(route, env, auth),
  'account-recovery': (route, request, env, auth) => accountRecovery(request, env, auth)
};

import { PUBLIC, SESSION } from '../auth/scopes.js';
import { startEnrollment, describeEnrollment, approveEnrollment, denyEnrollment, pollEnrollment, attestationChallenge, tpmActivation } from './enrollments.js';
import { enrollmentTokens, redeemEnrollmentToken } from './enrollment-tokens.js';
import { approvalReadiness } from './readiness.js';

const V1 = '/api/v1';

/**
 * A new device asking for a credential, the owner's answer, and enrollment tokens, declared here and
 * spread into API_ROUTES (src/index.js), the only dispatch table.
 */
export const ENROLLMENT_ROUTES = [
  { method: 'POST', path: `${V1}/enrollments`, access: PUBLIC, handler: 'enroll-start', free: true },
  { method: 'POST', path: `${V1}/enrollments/describe`, access: PUBLIC, handler: 'enroll-describe', free: true },
  { method: 'POST', path: `${V1}/enrollments/attestation-challenge`, access: PUBLIC, handler: 'attestation-challenge', free: true },
  { method: 'POST', path: `${V1}/enrollments/tpm-activation`, access: PUBLIC, handler: 'tpm-activation', free: true },
  { method: 'GET', path: `${V1}/enrollments/:id`, access: PUBLIC, handler: 'enroll-poll', query: [{ name: 'poll_token', in: 'query', required: true, schema: { type: 'string' } }] },
  { method: 'POST', path: `${V1}/enrollments/approve`, access: SESSION, handler: 'enroll-approve', billable: 'issue', quote: 'enrollment' },
  { method: 'POST', path: `${V1}/enrollments/readiness`, access: SESSION, handler: 'enroll-readiness' },
  { method: 'POST', path: `${V1}/enrollments/deny`, access: SESSION, handler: 'enroll-deny' },
  { method: 'POST', path: `${V1}/enrollments/redeem`, access: PUBLIC, handler: 'enroll-redeem', billable: 'issue' },
  { method: 'GET', path: `${V1}/enrollment-tokens`, access: 'credentials:issue', handler: 'enrollment-tokens' },
  { method: 'POST', path: `${V1}/enrollment-tokens`, access: 'credentials:issue', handler: 'enrollment-tokens' },
  { method: 'DELETE', path: `${V1}/enrollment-tokens/:id`, access: 'credentials:issue', handler: 'enrollment-tokens' }
];

/** Handlers of these routes, keyed by handler name. */
export const ENROLLMENT_HANDLERS = {
  'enroll-start': (route, request, env) => startEnrollment(request, env),
  'enroll-describe': (route, request, env) => describeEnrollment(request, env),
  'attestation-challenge': (route, request, env) => attestationChallenge(env),
  'tpm-activation': (route, request, env) => tpmActivation(request, env),
  'enroll-poll': (route, request, env) => pollEnrollment(route, request, env),
  'enroll-approve': (route, request, env, auth) => approveEnrollment(request, env, auth),
  'enroll-readiness': (route, request, env, auth) => approvalReadiness(request, env, auth),
  'enroll-deny': (route, request, env, auth) => denyEnrollment(request, env, auth),
  'enroll-redeem': (route, request, env) => redeemEnrollmentToken(request, env),
  'enrollment-tokens': enrollmentTokens
};

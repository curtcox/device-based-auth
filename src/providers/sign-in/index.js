import { CLERK } from './clerk.js';

/**
 * Sign-in providers: outside services a person may sign in to the dashboard with, besides their
 * devices. Each is optional (PRINCIPLES.md §9.2): an instance with none configured signs in with
 * devices only. Today there is one, Clerk.
 */
export const SIGN_IN_PROVIDERS = Object.freeze({ clerk: CLERK });

/** The provider that answers session bearer tokens on this instance, or null. */
export function sessionProvider(env) {
  return Object.values(SIGN_IN_PROVIDERS).find(p => p.configured(env)) ?? null;
}

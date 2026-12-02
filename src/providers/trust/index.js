/**
 * Workload issuer adapters for trust policies (STATUS B17, VX5). Each fills one contract:
 * { kind, cleanMatch(body, { grants }), issuers(match), mismatch(claims, match), describe(claims, match) }.
 * Optional assertAvailable(match, env) gates unverified surfaces; audience(match, issuer) pins
 * tokens whose issuer chooses their audience (Apps Script), instead of the default DBA issuer.
 * Later kinds (Entra, GitLab, Azure DevOps, Cloud Build) are additions here.
 */
import github from './github.js';
import google from './google.js';
import entra from './entra.js';

export const TRUST_ADAPTERS = Object.freeze({ github, google, entra });

/** The adapter for a trust kind, or undefined. */
export function trustAdapter(kind) { return Object.hasOwn(TRUST_ADAPTERS, kind) ? TRUST_ADAPTERS[kind] : undefined; }

/**
 * Link adapters by provider (STATUS B17, VX2). Each fills the same contract:
 * { provider, alg, kinds, operations, probePolicy, cleanTarget(body), audience(link, env),
 *   exchange(jwt, link, { fetcher, scope, now }), verifyCall(token, link, { fetcher }),
 *   setupSnippets(link, { issuer, subject, audience }), flag?, retryWindowMs?, retryable? }.
 */
import google from './google.js';
import microsoft from './microsoft.js';
import anthropic from './anthropic.js';
import openai from './openai.js';

export const LINK_ADAPTERS = Object.freeze({ google, microsoft, anthropic, openai });

/** The adapter for a provider id, or undefined. */
export function linkAdapter(provider) { return Object.hasOwn(LINK_ADAPTERS, provider) ? LINK_ADAPTERS[provider] : undefined; }

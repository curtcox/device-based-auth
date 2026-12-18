/**
 * Link adapters by provider (task B17, VX2). Each fills the same contract:
 * { provider, alg, kinds, operations, probePolicy, cleanTarget(body), audience(link, env),
 *   exchange(jwt, link, { fetcher, scope, now }), verifyCall(token, link, { fetcher }),
 *   setupSnippets(link, { issuer, subject, audience }), flag?, retryWindowMs?, retryable? }.
 * Adapters with `secret: true` (task B19 C5) hold the owner's sealed vendor secret instead of
 * exchanging a workload JWT: cleanSecret(secret), cleanInput(operation, input, link) and
 * call(token, link, operation, input, { fetcher }) replace exchange; there is no negative probe.
 */
import google from './google.js';
import microsoft from './microsoft.js';
import anthropic from './anthropic.js';
import openai from './openai.js';
import twilio from './twilio.js';
import elevenlabs from './elevenlabs.js';
import oidcBroker from './oidc-broker.js';

export const LINK_ADAPTERS = Object.freeze({ google, microsoft, anthropic, openai, twilio, elevenlabs, oidc_broker: oidcBroker });

/** The adapter for a provider id, or undefined. */
export function linkAdapter(provider) { return Object.hasOwn(LINK_ADAPTERS, provider) ? LINK_ADAPTERS[provider] : undefined; }

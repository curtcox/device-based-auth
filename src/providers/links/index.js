/**
 * Link adapters by provider (task B17, VX2). Each fills the same contract:
 * { provider, alg, kinds, operations, probePolicy, cleanTarget(body), audience(link, env),
 *   exchange(jwt, link, { fetcher, scope, now }), verifyCall(token, link, { fetcher }),
 *   setupSnippets(link, { issuer, subject, audience }), flag?, retryWindowMs?, retryable? }.
 * An adapter whose target can only be completed after the link exists (Anthropic's rule names the
 * link's subject) has lateTarget (member names) and finishTarget(target, late).
 * Adapters with `secret: true` (task B19 C5) hold the owner's sealed vendor secret instead of
 * exchanging a workload JWT: cleanSecret(secret), cleanInput(operation, input, link) and
 * call(token, link, operation, input, { fetcher }) replace exchange; there is no negative probe.
 */
import { flagEnabled } from '../registry.js';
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

/** Is this adapter's vendor turned on here? */
export const linkOffered = (env, adapter) => !adapter.flag || flagEnabled(env, adapter.flag);

/** The providers this server can link now, for the dashboard's form. */
export const linkProviders = env => Object.keys(LINK_ADAPTERS).filter(id => linkOffered(env, LINK_ADAPTERS[id]));

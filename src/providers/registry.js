/**
 * Provider registry (task B17, todo/vendor_integrations.md VX1): one data descriptor per vendor,
 * read by every shared foundation (links, trust policies, handout, proxy, events, broker), plus
 * the one table of feature flags for betas and unverified items. Adding a vendor means adding a
 * descriptor here and an adapter per foundation it uses.
 */
import github from './github.js';
import anthropic from './anthropic.js';
import openai from './openai.js';
import microsoft from './microsoft.js';
import google from './google.js';

export const PROVIDERS = Object.freeze(Object.fromEntries([github, anthropic, openai, microsoft, google].map(d => [d.id, Object.freeze(d)])));

/**
 * Flags shared by every provider. `d37_prices` gates every route priced by the D37 family prices
 * (todo/vendor_integrations.md §6), settled by the owner on 2026-12-01; {"d37_prices":false} takes
 * them all off at once (503 prices_pending).
 */
const SHARED_FLAGS = [
  { id: 'twilio_links', description: 'Twilio links holding the owner\'s sealed API secret, for an SMS or a spoken call made by devicebasedauth.org (task B19 C5). Off until checked against live Twilio.', default: false, local: true, fallback: 'Creating or using a Twilio link answers 503 provider_disabled.' },
  { id: 'elevenlabs_links', description: 'ElevenLabs links holding the owner\'s sealed API key, for text to speech made by devicebasedauth.org (task B19 C5). Off until checked against live ElevenLabs.', default: false, local: true, fallback: 'Creating or using an ElevenLabs link answers 503 provider_disabled.' },
  { id: 'oidc_broker_links', description: 'OIDC broker links (^oidc-broker-links): a token service the owner runs, such as cloudflare-sts, trades devicebasedauth.org workload tokens for short-lived vendor tokens. Off until checked against a live cloudflare-sts (docs/ops/live-checks.md).', default: false, local: true, fallback: 'Creating or using an OIDC broker link answers 503 provider_disabled.' },
  { id: 'd37_prices', description: 'Family prices for vendor operations (D37) are settled; the owner approved them on 2026-12-01. {"d37_prices":false} turns their routes off.', default: true, fallback: 'Routes priced by D37 answer 503 prices_pending.' },
  { id: 'operator_payers', description: 'Operator-paid model calls (VX10 payer balance): the account pays µ$ while devicebasedauth.org\'s own vendor organization is billed. Waits on the operator registrations (D26, D29, D35) and DBA_OPERATOR_PAYERS.', default: false, fallback: 'Calls naming payer balance answer 409 payer_not_available; links still pay.' },
  { id: 'circles', description: 'Person-owned circle gates and service circles (task B19, spec/circles.md, spec/service-circles.md) are on; the owner turned them on in production on 2026-12-17. {"circles":false} turns them off.', default: true, fallback: 'Creating a circle gate answers gate_kind_not_available; the circle and service-circle routes answer 404.' },
  { id: 'identity_gates', description: 'Identity gates (^mp-identity-gate, spec/identity-checks.md): people the owner chose say whether it is really the owner who asks, with a receipt their device signs. Off until P2PMFA makes receipts. Needs circles.', default: false, local: true, fallback: 'Creating an identity gate answers gate_kind_not_available.' },
  { id: 'group_gates', description: 'Group gates (todo/group_gate.md) are on; the owner approved the group_invite price on 2026-11-29. {"group_gates":false} turns them off.', default: true, fallback: 'Creating a group gate answers gate_kind_not_available.' }
];

export const FLAGS = Object.freeze([...SHARED_FLAGS, ...Object.values(PROVIDERS).flatMap(p => p.flags.map(f => ({ ...f, provider: p.id })))]);

function overrides(env) {
  try { const value = JSON.parse(env.PROVIDER_FLAGS || '{}'); return value && typeof value === 'object' && !Array.isArray(value) ? value : {}; } catch { return {}; }
}

/**
 * Is a flag on? The PROVIDER_FLAGS variable (JSON {id: boolean}) overrides; otherwise the flag's
 * default, or its `local` default in local mode.
 * @param {object} env Worker environment
 * @param {string} id flag id
 */
export function flagEnabled(env, id) {
  const flag = FLAGS.find(f => f.id === id);
  if (!flag) throw new Error(`unknown flag ${id}`);
  const set = overrides(env);
  if (typeof set[id] === 'boolean') return set[id];
  return env.ENVIRONMENT === 'local' && flag.local !== undefined ? flag.local : flag.default;
}

/** A provider's descriptor, or undefined. */
export function provider(id) { return Object.hasOwn(PROVIDERS, id) ? PROVIDERS[id] : undefined; }

const PART = { int: '\\d{1,20}', email: '[^\\s@/]{1,64}@[^\\s@/]{1,255}', glob: '[^\\s]{1,400}', range: '[^\\s/]{1,100}', default: '[A-Za-z0-9_.!~@=+-]{1,256}' };
const compiled = new Map();
function compile(template) {
  if (!compiled.has(template)) {
    const names = [];
    const source = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{(\w+)(?::(\w+))?\}/g, (_, name, type) => { names.push(name); return `(${PART[type] || PART[name] || PART.default})`; });
    compiled.set(template, { names, regex: new RegExp(`^${source}$`) });
  }
  return compiled.get(template);
}

/**
 * Parse a grant resource against a provider audience's resource templates
 * (`repo:{id:int}`, `drive:{id}/path:{glob}`, …). Returns { kind, template, parts } or null.
 * @param {string} providerId
 * @param {string} resource
 */
export function parseResource(providerId, resource) {
  const resources = provider(providerId)?.audience?.resources;
  if (!resources || typeof resource !== 'string') return null;
  for (const [kind, templates] of Object.entries(resources)) for (const template of templates) {
    const { names, regex } = compile(template);
    const match = resource.match(regex);
    if (match) return { kind, template, parts: Object.fromEntries(names.map((n, i) => [n, match[i + 1]])) };
  }
  return null;
}

/**
 * The vendor permission an action needs, and whether a resource is allowed for it.
 * Returns { permission, resources } or null for an action not in the table.
 */
export function actionFor(providerId, action) {
  const audience = provider(providerId)?.audience;
  if (!audience || typeof action !== 'string' || !action.startsWith(`${audience.namespace}:`)) return null;
  return audience.actions[action.slice(audience.namespace.length + 1)] ?? null;
}

/**
 * A vendor error in the shared shape `{ error, code: "<vendor>_<status>", <vendor>: {…} }`.
 * @param {string} providerId
 * @param {number} status the vendor's HTTP status
 * @param {object} [detail] the vendor's own code and message, already trimmed
 */
export function providerError(providerId, status, detail = {}) {
  const name = provider(providerId)?.name ?? providerId;
  return { error: `${name} answered ${status}`, code: `${providerId}_${status}`, [providerId]: detail };
}

/** The public status view (GET /api/v1/providers): descriptors without internals, and flags. */
export function providerStatus(env) {
  return {
    providers: Object.values(PROVIDERS).map(p => ({
      id: p.id, name: p.name, instance: { key: p.instance.key, values: p.instance.values },
      audience: p.audience ? { name: p.audience.name, namespace: p.audience.namespace, actions: Object.keys(p.audience.actions).map(a => `${p.audience.namespace}:${a}`) } : null,
      models: p.models, link_kinds: p.links.map(l => l.kind), trust_kinds: p.trust.kinds
    })),
    flags: FLAGS.map(f => ({ id: f.id, provider: f.provider ?? null, enabled: flagEnabled(env, f.id), description: f.description, fallback: f.fallback }))
  };
}

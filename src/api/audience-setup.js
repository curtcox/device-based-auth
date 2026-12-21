/**
 * POST /api/v1/audiences/:name/setup (spec/audience-setup.md): register a site, or bring its
 * registration up to date, from the setup file the site publishes. One call registers a new
 * audience. An existing one changes only when the caller sends back the digest of the differences
 * it was shown, so neither a surprise nor a file swapped meanwhile is applied.
 */
import { ApiError, assert, readJson } from '../utils/errors.js';
import { rpc } from '../utils/rpc.js';
import { price } from '../utils/pricing.js';
import { AUDIENCE_NAME } from '../durable-objects/registry/audiences.js';
import { newAudience, registerAudience, audienceChanges, updateAudience } from './audiences.js';
import { SETUP_FIELDS, fetchAudienceSetup, linkUrl, keepOwnerGates, setupDifferences, differencesDigest, setupUrl } from '../services/audience-setup.js';

/** The registered audience, or null. */
async function registered(env, name) {
  try { return await rpc(env.REGISTRY, 'global', 'get', { name }); } catch (error) {
    if (error instanceof ApiError && error.code === 'unknown_audience') return null;
    throw error;
  }
}

/** Register or update the audience `:name` from its own setup file. Answers an `outcome`. */
export async function audienceSetup(route, request, env, auth) {
  const name = route.params.name;
  assert(AUDIENCE_NAME.test(name), 'invalid_audience', 'Use a lower-case public hostname');
  setupUrl(env, name); // refuses loopback names outside local mode before anything is charged
  const { digest, preview = false } = await readJson(request, 1024);
  assert(digest === undefined || (typeof digest === 'string' && digest.length <= 64), 'invalid_request', 'digest must be the digest an earlier answer gave');
  assert(typeof preview === 'boolean', 'invalid_request', 'preview must be true or false');
  // The fetch is paid for before it is made: an answer of any kind costs a read.
  const paid = await rpc(env.ACCOUNTS, auth.account, 'charge', { kind: 'read', amount: price('read'), aggregate: true });
  const answer = (outcome, more = {}, change = null) => ({
    name, outcome, ...more,
    cost_microdollars: paid.charged + (change?.cost_microdollars ?? 0),
    balance_microdollars: change?.balance_microdollars ?? paid.balance_microdollars
  });
  const current = await registered(env, name);
  const { url, file, reason, detail } = await fetchAudienceSetup(env, name);
  if (current && current.owner !== auth.account) return answer('registered_elsewhere', { url, link_url: linkUrl(name, file, env) });
  const unsupported = (why, text) => answer('unsupported', { url, reason: why, ...(text ? { detail: text } : {}), registered: !!current });
  if (!file) return unsupported(reason, detail);
  // An existing owner has proven the domain already; a new one must be named by the site.
  if (!current && !file.accounts.includes(auth.account)) return answer('account_not_listed', { url, account: auth.account });
  const { namespace, ...wanted } = file.audience;
  if (current && namespace !== current.namespace) return unsupported('namespace_changed', `The file says ${JSON.stringify(namespace.slice(0, 64))}, but the audience is registered with "${current.namespace}", which cannot change`);
  let record;
  try {
    record = current
      ? audienceChanges(current, keepOwnerGates(Object.fromEntries(Object.entries(wanted).filter(([k]) => SETUP_FIELDS.includes(k))), current), env)
      : newAudience(name, { ...wanted, namespace }, env);
  } catch (error) {
    if (error instanceof ApiError && error.status === 400) return unsupported('invalid_document', error.message);
    throw error;
  }
  if (!current) {
    if (preview) return answer('ready', { url, audience: record });
    const made = await registerAudience(record, env, auth);
    return answer('registered', { url, audience: withoutMoney(made) }, made);
  }
  const changes = setupDifferences(current, record);
  if (!Object.keys(changes).length) return answer('current', { url });
  const now = await differencesDigest(changes);
  if (preview || digest !== now) return answer('review', { url, changes, digest: now });
  const updated = await updateAudience(current, Object.fromEntries(Object.keys(changes).map(k => [k, record[k]])), env, auth);
  return answer('updated', { url, changes, audience: withoutMoney(updated) }, updated);
}

function withoutMoney({ cost_microdollars: _cost, balance_microdollars: _balance, ...audience }) { return audience; }

/**
 * `dba audiences plan|apply|status FILE` (done/staged_provisioning.md SP3): bring one audience to
 * the state a file in the site's repository describes, as far as this credential may, and say
 * what is left for the owner. Every run reads the current state first, so `apply` resumes.
 *
 * Exit status: 0 when nothing is left, 3 when someone must act (publish a proof, add a gate, make a
 * change beyond this credential's spending limit), 2 when it cannot be done as asked.
 */
import { UsageError, ApiError } from '../errors.js';
import { out, readTextFile } from './profile.js';
import { accountAuth } from './named-lists.js';
import { parseDesired, planSteps, formatSteps, audienceChanges, createBody } from '../audiences-plan.js';

const USAGE = 'dba audiences plan FILE | apply FILE [--wait SECONDS] | status FILE';
export const NEEDS_ACTION = 3;
export const BLOCKED = 2;

/** GET a path, or null when the server answers one of `codes` (missing, or not allowed). */
async function readOrNull(client, path, auth, codes) {
  try { return await client.request('GET', path, auth); } catch (error) {
    if (error instanceof ApiError && codes.includes(error.code)) return null;
    throw error;
  }
}

/** The proof file as published now (the CLI fetches it itself, so it works before the audience exists). */
async function fetchProof(url, fetcher) {
  try {
    const response = await fetcher(url, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    return JSON.parse((await response.text()).slice(0, 4096));
  } catch { return null; }
}

/** Read everything the steps depend on. */
export async function assess(client, desired, auth, { fetcher = (...a) => globalThis.fetch(...a), withPrice = false } = {}) {
  fetcher ??= (...a) => globalThis.fetch(...a);
  const name = encodeURIComponent(desired.name);
  // The proof instructions are a signed token, stored nowhere: asking for them changes nothing,
  // and they say which account this credential belongs to.
  const instructions = await client.request('POST', `/api/v1/audiences/${name}/domain-proof`, auth);
  const account = instructions.document.account;
  const local = instructions.url.startsWith('http:');
  let current = await readOrNull(client, `/api/v1/audiences/${name}`, {}, ['unknown_audience']);
  let hidden = [];
  if (current?.owner === account) {
    const mine = await readOrNull(client, '/api/v1/audiences?mine=1', auth, ['insufficient_scope', 'forbidden']);
    const full = mine?.items?.find(a => a.name === desired.name);
    if (full) current = full; else hidden = ['revocation_webhook'];
  }
  const published = !current && !local ? await fetchProof(instructions.url, fetcher) : null;
  const gates = desired.needs_gates.length ? (await readOrNull(client, '/api/v1/gates', auth, ['insufficient_scope', 'forbidden']))?.items ?? null : [];
  const price = withPrice ? (await readOrNull(client, '/api/v1/prices', {}, ['not_found']))?.skus?.audience?.price_microdollars : undefined;
  return { account, current, hidden, gates, price, origin: client.origin, now: Math.floor(Date.now() / 1000), proof: { url: instructions.url, local, published, document: instructions.document } };
}

/** The exit status the steps call for. */
export function exitFor(steps) {
  if (steps.some(s => s.state === 'blocked')) return BLOCKED;
  return steps.some(s => s.state !== 'done') ? NEEDS_ACTION : 0;
}

function showProof(state) {
  out(`Publish this as JSON at ${state.proof.url} (it expires in 15 minutes; then run apply again):`);
  out(JSON.stringify(state.proof.document));
}

/** Say what an error the owner must resolve means; rethrow anything else. */
function handOff(error, file) {
  if (!(error instanceof ApiError)) throw error;
  const again = `then run dba audiences apply ${file} again`;
  if (error.code === 'credential_budget_reached') out(`! This change costs ${error.body?.price_microdollars} µ$, beyond this credential's monthly limit (${error.body?.spent_microdollars} of ${error.body?.limit_microdollars} µ$ spent). The owner can apply it with their own credential or an API key (DBA_API_KEY), or wait for next month.`);
  else if (error.status === 402) out(`! The account's balance is too low for this change (${error.message}). The owner adds credit in the dashboard; ${again}.`);
  else if (error.code === 'reverification_required') out(`! ${error.message}. The owner confirms in the dashboard; ${again}.`);
  else throw error;
  return NEEDS_ACTION;
}

/**
 * One pass of apply: do the steps this credential may, in order. Returns an exit status, or
 * null when it changed something and the state should be read again.
 */
async function applyOnce(client, desired, auth, state, file) {
  const steps = planSteps(desired, state);
  const proof = steps.find(s => s.step === 'domain proof');
  if (steps.some(s => s.state === 'blocked')) { for (const line of formatSteps(desired, steps)) out(line); return BLOCKED; }
  const name = encodeURIComponent(desired.name);
  const testWebhook = async () => {
    try { const r = await client.request('POST', `/api/v1/audiences/${name}/webhook-test`, auth); out(`Webhook test: ${r.delivered ? 'delivered' : `not delivered (${r.error ?? `HTTP ${r.status}`})`}.`); }
    catch (error) { out(`Webhook test: failed (${error.message}).`); }
  };
  if (!state.current) {
    if (proof.state !== 'done') { out(`→ domain proof: ${proof.detail}`); showProof(state); return NEEDS_ACTION; }
    try {
      const created = await client.request('POST', '/api/v1/audiences', { ...auth, body: createBody(desired) });
      out(`Registered ${created.name} for ${created.cost_microdollars} µ$.`);
      if (desired.revocation_webhook) await testWebhook();
      return null;
    } catch (error) {
      if (error instanceof ApiError && error.code === 'domain_unverified') { out(`→ domain proof: ${error.message}`); showProof(state); return NEEDS_ACTION; }
      if (error instanceof ApiError && error.code === 'audience_exists') return null; // made meanwhile: read again
      return handOff(error, file);
    }
  }
  const { changes, unknown } = audienceChanges(desired, state.current, { hidden: state.hidden });
  if (Object.keys(changes).length) {
    for (const field of unknown) changes[field] = desired[field];
    try {
      const updated = await client.request('PATCH', `/api/v1/audiences/${name}`, { ...auth, body: changes });
      out(`Changed ${Object.keys(changes).join(', ')} for ${updated.cost_microdollars} µ$.`);
      if (changes.revocation_webhook) await testWebhook();
      return null;
    } catch (error) { return handOff(error, file); }
  }
  for (const line of formatSteps(desired, steps)) out(line);
  return exitFor(steps);
}

/** `dba audiences plan|apply|status FILE`. */
export async function audiencesCommand(profile, { options, positionals }, { sleep = ms => new Promise(r => setTimeout(r, ms)), fetcher } = {}) {
  const [sub, file] = positionals;
  if (!['plan', 'apply', 'status'].includes(sub) || !file) throw new UsageError(`Usage: ${USAGE}`);
  const text = await readTextFile(file);
  if (text === null || text === undefined) throw new UsageError(`Cannot read ${file}`);
  const desired = parseDesired(text);
  const auth = await accountAuth(profile, 'audiences:write');
  const client = profile.client;
  if (sub !== 'apply') {
    const state = await assess(client, desired, auth, { withPrice: sub === 'plan', fetcher });
    const steps = planSteps(desired, state);
    if (options.json) out(JSON.stringify({ name: desired.name, account: state.account, steps, ...(state.price !== undefined ? { price_microdollars: state.price } : {}) }, null, 2));
    else {
      for (const line of formatSteps(desired, steps, { price: state.price })) out(line);
      if (sub === 'plan' && steps.some(s => s.step === 'domain proof' && s.state === 'todo')) showProof(state);
    }
    return exitFor(steps);
  }
  const wait = options.wait === undefined ? 0 : Number(options.wait);
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 345600) throw new UsageError('--wait must be 0–345600 seconds');
  const until = Date.now() + wait * 1000;
  for (let passes = 0; passes < 1000; passes++) {
    const code = await applyOnce(client, desired, auth, await assess(client, desired, auth, { fetcher }), file);
    if (code === null) continue;
    if (code !== NEEDS_ACTION || Date.now() >= until) return code;
    out(`Waiting (until ${new Date(until).toISOString()}); checking again in 15 seconds…`);
    await sleep(15000);
  }
  return NEEDS_ACTION;
}

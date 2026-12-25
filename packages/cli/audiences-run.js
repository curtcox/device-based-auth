/**
 * Plan and apply one audience (done/staged_provisioning.md SP3, SP4), with no I/O of its own: the
 * caller passes `request` and `say`, so `dba audiences` and the MCP tools plan_audience and
 * apply_audience run the same steps. Every pass reads the current state first, so applying again
 * resumes wherever the last pass (or the owner) left off.
 */
import { ApiError } from './errors.js';
import { planSteps, formatSteps, audienceChanges, createBody } from './audiences-plan.js';

export const NEEDS_ACTION = 3;
export const BLOCKED = 2;

/**
 * @typedef {(method: string, path: string, options?: { body?: object, auth?: boolean }) => Promise<object>} AudienceRequest
 *   Calls the API (with the caller's credential unless `auth` is false) and answers its JSON, or
 *   throws an ApiError carrying the answer's { code, status, body }.
 */

/** GET a path, or null when the server answers one of `codes` (missing, or not allowed). */
async function readOrNull(request, path, codes, auth = true) {
  try { return await request('GET', path, { auth }); } catch (error) {
    if (error instanceof ApiError && codes.includes(error.code)) return null;
    throw error;
  }
}

/** The audience as its owner sees it, or as anyone does with the fields that hides named in `hidden`. */
async function readAudience(request, desired, account) {
  const current = await readOrNull(request, `/api/v1/audiences/${encodeURIComponent(desired.name)}`, ['unknown_audience'], false);
  if (current?.owner !== account) return { current, hidden: [] };
  const mine = await readOrNull(request, '/api/v1/audiences?mine=1', ['insufficient_scope', 'forbidden']);
  const full = mine?.items?.find(a => a.name === desired.name);
  return full ? { current: full, hidden: [] } : { current, hidden: ['revocation_webhook', 'account_events'] };
}

/** The change request already asking for account events, so the owner is not asked twice; or null. */
async function accountEventsRequest(request, desired, { account, current, hidden }) {
  if (!desired.account_events || current?.owner !== account || current.account_events || hidden.length) return null;
  const { items } = await request('GET', '/api/v1/change-requests');
  return items.find(c => c.kind === 'account_events_on' && c.params.audience === desired.name) ?? null;
}

/** The account's gates when the audience needs any: null when this credential may not read them. */
async function readGates(request, desired) {
  if (!desired.needs_gates.length) return [];
  return (await readOrNull(request, '/api/v1/gates', ['insufficient_scope', 'forbidden']))?.items ?? null;
}

/**
 * Read everything the steps depend on.
 * @param {AudienceRequest} request
 * @param {object} desired from parseDesired
 * @param {{ fetchProof?: (url: string) => Promise<object|null>, withPrice?: boolean, origin: string }} options
 *   fetchProof reads the published proof file; without it the proof is left unchecked
 *   (`published` undefined) and registration checks it.
 */
export async function assessAudience(request, desired, { fetchProof, withPrice = false, origin }) {
  // The proof instructions are a signed token, stored nowhere: asking for them changes nothing,
  // and they say which account this credential belongs to.
  const instructions = await request('POST', `/api/v1/audiences/${encodeURIComponent(desired.name)}/domain-proof`);
  const account = instructions.document.account;
  const local = instructions.url.startsWith('http:');
  const { current, hidden } = await readAudience(request, desired, account);
  const asked = await accountEventsRequest(request, desired, { account, current, hidden });
  const published = !current && !local ? (fetchProof ? await fetchProof(instructions.url) : undefined) : null;
  const gates = await readGates(request, desired);
  const price = withPrice ? (await readOrNull(request, '/api/v1/prices', ['not_found'], false))?.skus?.audience?.price_microdollars : undefined;
  return { account, current, hidden, request: asked, gates, price, origin, now: Math.floor(Date.now() / 1000), proof: { url: instructions.url, local, published, document: instructions.document } };
}

/** The exit status the steps call for: 0 nothing left, NEEDS_ACTION, or BLOCKED. */
export function exitFor(steps) {
  if (steps.some(s => s.state === 'blocked')) return BLOCKED;
  return steps.some(s => s.state !== 'done') ? NEEDS_ACTION : 0;
}

/** The lines that show the proof document to publish. */
export function proofLines(state, again) {
  return [`Publish this as JSON at ${state.proof.url} (it expires in 15 minutes; then ${again}):`, JSON.stringify(state.proof.document)];
}

/** What an error the owner must resolve means, or null for any other error. */
export function handOffMessage(error, again) {
  if (!(error instanceof ApiError)) return null;
  if (error.code === 'credential_budget_reached') return `! This change costs ${error.body?.price_microdollars} µ$, beyond this credential's monthly limit (${error.body?.spent_microdollars} of ${error.body?.limit_microdollars} µ$ spent). The owner can apply it with their own credential or an API key, or wait for next month.`;
  if (error.status === 402) return `! The account's balance is too low for this change (${error.message}). The owner adds credit in the dashboard; then ${again}.`;
  if (error.code === 'reverification_required') return `! ${error.message}. The owner confirms in the dashboard; then ${again}.`;
  return null;
}

/**
 * One pass of apply: do the steps this credential may, in order.
 * @param {AudienceRequest} request
 * @param {{ say: (line: string) => void, again: string, askSeconds?: number }} io what to print, how
 *   to resume, and how long the owner has to approve a change asked for here
 * @returns {Promise<number|null>} an exit status, or null when it changed something and the
 *   state should be read again
 */
export async function applyAudienceOnce(request, desired, state, { say, again, askSeconds = 900 }) {
  const steps = planSteps(desired, state);
  const proof = steps.find(s => s.step === 'domain proof');
  if (steps.some(s => s.step === 'audience' && s.state === 'blocked')) { for (const line of formatSteps(desired, steps)) say(line); return BLOCKED; }
  const name = encodeURIComponent(desired.name);
  const handOff = error => { const message = handOffMessage(error, again); if (!message) throw error; say(message); return NEEDS_ACTION; };
  const showProof = detail => { say(`→ domain proof: ${detail}`); for (const line of proofLines(state, again)) say(line); return NEEDS_ACTION; };
  const testWebhook = async () => {
    try { const r = await request('POST', `/api/v1/audiences/${name}/webhook-test`); say(`Webhook test: ${r.delivered ? 'delivered' : `not delivered (${r.error ?? `HTTP ${r.status}`})`}.`); }
    catch (error) { say(`Webhook test: failed (${error.message}).`); }
  };
  if (!state.current) {
    // An unchecked proof (published undefined) is left to registration, which checks it itself.
    if (proof.state !== 'done' && state.proof.published !== undefined) return showProof(proof.detail);
    return registerAudience(request, desired, { say, testWebhook, showProof, handOff });
  }
  const { changes, unknown } = audienceChanges(desired, state.current, { hidden: state.hidden });
  if (Object.keys(changes).length) {
    for (const field of unknown) changes[field] = desired[field];
    try {
      const updated = await request('PATCH', `/api/v1/audiences/${name}`, { body: changes });
      say(`Changed ${Object.keys(changes).join(', ')} for ${updated.cost_microdollars} µ$.`);
      if (changes.revocation_webhook) await testWebhook();
      return null;
    } catch (error) { return handOff(error); }
  }
  const events = steps.find(s => s.step === 'account events');
  const waiting = ['pending', 'approved', 'applying', 'denied'].includes(state.request?.status);
  if (events && (events.state === 'todo' || (events.state === 'owner' && !state.hidden.length && !waiting))) {
    try { await setAccountEvents(request, desired, { say, askSeconds }); return null; } catch (error) { return handOff(error); }
  }
  for (const line of formatSteps(desired, steps)) say(line);
  return exitFor(steps);
}

/** Register the audience: null when it exists afterwards, else the exit status. */
async function registerAudience(request, desired, { say, testWebhook, showProof, handOff }) {
  try {
    const created = await request('POST', '/api/v1/audiences', { body: createBody(desired) });
    say(`Registered ${created.name} for ${created.cost_microdollars} µ$.`);
    if (desired.revocation_webhook) await testWebhook();
    return null;
  } catch (error) {
    if (error instanceof ApiError && error.code === 'domain_unverified') return showProof(error.message);
    if (error instanceof ApiError && error.code === 'audience_exists') return null; // made meanwhile: read again
    return handOff(error);
  }
}

/**
 * Set account changes as the file says. Turning them on is the owner's to approve: an API key or a
 * recently signed-in owner may do it at once, and a device is told to ask, so it asks.
 */
async function setAccountEvents(request, desired, { say, askSeconds }) {
  const on = desired.account_events;
  try {
    const r = await request('PATCH', `/api/v1/audiences/${encodeURIComponent(desired.name)}`, { body: { account_events: on } });
    say(`Turned account events ${on ? 'on' : 'off'} for ${r.cost_microdollars} µ$.`);
  } catch (error) {
    if (!(error instanceof ApiError) || error.body?.change_request?.kind !== 'account_events_on') throw error;
    const asked = await request('POST', '/api/v1/change-requests', { body: { kind: 'account_events_on', params: { audience: desired.name }, wait_seconds: askSeconds } });
    say(`Asked the account owner for ${asked.cost_microdollars} µ$: ${asked.summary}. Approve it at ${asked.gate_request?.approve_url ?? asked.approve_url}`);
  }
}

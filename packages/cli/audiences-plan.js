/**
 * `dba audiences plan|apply|status` (done/staged_provisioning.md SP3): the pure parts. A desired
 * state file names one audience as it should be; the steps to get there are worked out afresh
 * from what the server holds each time, so running `apply` again resumes wherever the last run
 * (or the owner) left off.
 */
import { UsageError } from './errors.js';

/** Fields of an audience a desired-state file may set, as POST and PATCH /api/v1/audiences take them. */
export const AUDIENCE_FIELDS = ['description', 'catalog', 'redirect_uris', 'revocation_webhook', 'accept_access_tokens', 'sign_in_gates', 'server_keys', 'connector', 'sign_in_subject'];
const NAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
const GATE_KIND = /^[a-z_]{1,32}$/;

/**
 * Read a desired-state file: { name, namespace, description?, catalog?, redirect_uris?,
 * revocation_webhook?, accept_access_tokens?, sign_in_gates?, server_keys?, connector?,
 * account_events?, needs_gates?: [{ kind }] }. The server checks the values; this checks the shape.
 */
export function parseDesired(text) {
  let value;
  try { value = JSON.parse(text); } catch { throw new UsageError('The audience file must hold JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new UsageError('The audience file must hold one JSON object');
  const known = new Set(['name', 'namespace', 'account_events', 'needs_gates', ...AUDIENCE_FIELDS]);
  const extra = Object.keys(value).filter(k => !known.has(k));
  if (extra.length) throw new UsageError(`The audience file has unknown members: ${extra.join(', ')} (known: ${[...known].join(', ')})`);
  const name = String(value.name ?? '').toLowerCase();
  if (!NAME.test(name)) throw new UsageError('The audience file needs "name": the audience\'s host name, such as staging.example.com');
  if (typeof value.namespace !== 'string' || !value.namespace) throw new UsageError('The audience file needs "namespace": the prefix of its actions, such as example-staging');
  if (value.account_events !== undefined && typeof value.account_events !== 'boolean') throw new UsageError('"account_events" must be true or false');
  if (value.account_events && !value.revocation_webhook) throw new UsageError('"account_events": true needs "revocation_webhook" in the file: the address your account\'s changes are sent to');
  const needs = value.needs_gates ?? [];
  if (!Array.isArray(needs) || needs.some(g => !g || typeof g.kind !== 'string' || !GATE_KIND.test(g.kind))) throw new UsageError('"needs_gates" must be a list of { "kind": "passkey" } and the like');
  return { ...value, name, needs_gates: needs };
}

/**
 * Does `have` already hold `want`? Objects: every member of `want` is held (the server may add its
 * own, such as defaults); lists: the same length, item by item; anything else: equal.
 */
export function covers(want, have) {
  if (Array.isArray(want)) return Array.isArray(have) && have.length === want.length && want.every((w, i) => covers(w, have[i]));
  if (want && typeof want === 'object') return !!have && typeof have === 'object' && !Array.isArray(have) && Object.entries(want).every(([k, v]) => GATE_POLICIES.has(k) ? samePolicy(v, have[k]) : covers(v, have[k]));
  return want === have;
}

const GATE_POLICIES = new Set(['gates', 'sign_in_gates']);
/** A gate policy as the server keeps it: what asks for nothing is left out, and `all` brings its own require and kinds. */
const keptPolicy = ({ require, kinds, fail_open, all }) => [!!(require || all), all ? [] : kinds ?? null, all ?? null, fail_open === false];
/** Is this the policy held? Asking for less than the server holds is a change too, unlike a default it added. */
function samePolicy(want, have) {
  const [a, b] = [want ?? {}, have ?? {}].map(keptPolicy);
  return covers(a, b) && covers(b, a);
}

/**
 * What a PATCH must change: the desired fields the audience does not hold. A field the record
 * does not show (the revocation webhook, in the public view) is `unknown`, not changed: changing
 * it costs an audience change each time, so `apply` sends it only with other changes.
 */
export function audienceChanges(desired, current, { hidden = [] } = {}) {
  const changes = {}; const unknown = [];
  for (const field of AUDIENCE_FIELDS) {
    if (desired[field] === undefined) continue;
    if (hidden.includes(field)) { unknown.push(field); continue; }
    if (!covers({ [field]: desired[field] }, current)) changes[field] = desired[field];
  }
  return { changes, unknown };
}

/**
 * The step for `account_events`, or null when the file does not set it. Turning it on tells a site
 * about the whole account, so only the owner can approve it; turning it off narrows what is sent.
 * `state.request` is the newest change request of this credential for it, if any.
 */
function accountEventsStep(desired, state) {
  if (desired.account_events === undefined) return null;
  const at = (s, detail) => ({ step: 'account events', state: s, detail });
  const on = !!state.current?.account_events;
  if (state.hidden?.includes('account_events')) return at('owner', `not checked: this credential cannot read the setting (add dba:audiences:read for ${desired.name})`);
  if (on === desired.account_events) return at('done', on ? 'on' : 'off');
  if (!desired.account_events) return at('todo', 'stop sending your account\'s changes');
  if (!state.current) return at('owner', 'once it is registered, apply turns it on, asking the owner first unless it uses an API key');
  const asked = state.request;
  if (asked?.status === 'denied') return at('blocked', `the owner denied it (${asked.id}): take account_events out of the file, or ask again with dba changes request or request_change`);
  if (['pending', 'approved', 'applying'].includes(asked?.status)) return at('owner', `waiting for the owner to approve ${asked.id}: ${state.origin}/app.html#approvals&account=${encodeURIComponent(state.account)}`);
  return at('owner', 'apply turns it on, asking the owner first unless it uses an API key');
}

/** The body for POST /api/v1/audiences. */
export function createBody(desired) {
  return Object.fromEntries(['name', 'namespace', ...AUDIENCE_FIELDS].filter(k => desired[k] !== undefined).map(k => [k, desired[k]]));
}

/**
 * Is the published proof (what the CLI fetched from the proof URL, or null) the one this account
 * needs? Registration accepts a live challenge document from the proof route or { account }.
 * @returns {'published'|'missing'|'other_account'|'expired'|'wrong_host'}
 */
export function proofState(published, { account, hostname, now }) {
  if (!published || typeof published !== 'object') return 'missing';
  if (published.account !== account) return 'other_account';
  if (published.format === undefined && published.challenge === undefined && published.hostname === undefined) return 'published';
  if (published.hostname !== hostname) return 'wrong_host';
  return Number.isFinite(published.expires_at) && published.expires_at > now ? 'published' : 'expired';
}

/**
 * The steps, each { step, state, detail }, state one of done, todo (this credential can do it),
 * owner (the owner must act) or blocked (it cannot be done as asked). `state` holds what was read:
 * { account, proof: { url, local, published (undefined: not checked) }, current (or null), hidden,
 * gates (or null), origin, now }.
 */
export function planSteps(desired, state) {
  const steps = [];
  const { current, account, proof } = state;
  const step = (name, s, detail) => steps.push({ step: name, state: s, detail });
  if (current && current.owner !== account) {
    step('audience', 'blocked', `${desired.name} is registered to another account (${current.owner}); this one is ${account}.`);
    return steps;
  }
  if (current) step('domain proof', 'done', 'not needed: the audience is registered to this account');
  else if (proof.local) step('domain proof', 'done', 'not needed in local development');
  else if (proof.published === undefined) step('domain proof', 'todo', `publish the document below at ${proof.url}; registering checks it`);
  else {
    const s = proofState(proof.published, { account, hostname: desired.name, now: state.now });
    const publish = `publish the document below at ${proof.url}`;
    step('domain proof', s === 'published' ? 'done' : 'todo', {
      published: `${proof.url} names this account`, missing: `${proof.url} has no proof yet: ${publish}`,
      other_account: `${proof.url} names account ${proof.published?.account}, not this one (${account}): ${publish}`,
      expired: `the proof at ${proof.url} has expired: ${publish}`, wrong_host: `the proof at ${proof.url} is for ${proof.published?.hostname}: ${publish}`
    }[s]);
  }
  if (current) step('create', 'done', `${desired.name} exists`);
  else step('create', 'todo', `register ${desired.name} (namespace ${desired.namespace})`);
  if (current) {
    const { changes, unknown } = audienceChanges(desired, current, { hidden: state.hidden });
    const fields = Object.keys(changes);
    const unread = unknown.length ? `; ${unknown.join(', ')} not checked: this credential cannot read ${unknown.length === 1 ? 'it' : 'them'} (add dba:audiences:read for ${desired.name})${fields.length ? ', so it is sent with the changes' : ''}` : '';
    step('update', fields.length ? 'todo' : 'done', `${fields.length ? `change ${fields.join(', ')}` : 'matches the file'}${unread}`);
  }
  const events = accountEventsStep(desired, state);
  if (events) steps.push(events);
  for (const { kind } of desired.needs_gates) {
    if (!state.gates) step(`${kind} gate`, 'owner', 'cannot read the account\'s gates with this credential (add dba:gates:read)');
    else if (state.gates.some(g => g.kind === kind && g.state === 'active')) step(`${kind} gate`, 'done', 'active');
    else step(`${kind} gate`, 'owner', `the owner adds a ${kind} gate: ${state.origin}/app.html#gates`);
  }
  return steps;
}

/** Lines for the steps, then what is left. */
export function formatSteps(desired, steps, { price } = {}) {
  const mark = { done: '✓', todo: '→', owner: '!', blocked: '✗' };
  const lines = [`${desired.name}:`, ...steps.map(s => `  ${mark[s.state]} ${s.step}: ${s.detail}`)];
  const todo = steps.filter(s => s.state === 'todo').length;
  const owner = steps.filter(s => s.state === 'owner' || s.state === 'blocked');
  if (price !== undefined && todo) lines.push(`Each audience change costs ${price} µ$.`);
  lines.push(!todo && !owner.length ? 'Nothing left to do.' : `${todo} step${todo === 1 ? '' : 's'} for dba audiences apply${owner.length ? `; ${owner.length} for the owner` : ''}.`);
  return lines;
}

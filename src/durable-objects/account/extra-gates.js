import { gateKey, gateActive, loadGates, meetsPolicy, OWNER_GATE } from '../gates.js';
import { checksHoldUntil } from '../identity-checks.js';
import { extraSignature, findRequest, lastDeadline, liveExtras, requestKey, APPROVED_TTL_MS } from '../gate-requests.js';
import { gateFact, gateMeetsRequirement } from '../../../packages/verify/src/gate-policy.js';
import { GATE_LIMITS } from '../../../packages/verify/src/grants.js';
import { rpc } from '../../utils/rpc.js';
import { charge } from '../ledger.js';

/**
 * More proof for one request (^mp-extra-gates, spec/credential.md §8): what a site asks for beyond
 * the grant's own gates. Each requirement that no entry of the grant meets is a gate request of
 * its own beside the grant's, so nothing already waiting or approved is reset, and the site pays
 * for it while the account's owner pays for theirs.
 */

/** The account's gates that can meet a requirement, as one entry, or null. */
async function entryFor(tx, wanted, deviceId) {
  const rows = [OWNER_GATE, ...(await tx.list({ prefix: gateKey('') })).values()];
  // Circle changes that are due apply before a circle is measured.
  const gates = await loadGates(tx, rows.map(g => g.id));
  const wait = wanted.min_wait_s ? { min_wait_s: wanted.min_wait_s } : {};
  const any = [...gates.values()].filter(gate => gateActive(gate) && gate.purpose !== 'address' && !(gate.device_id && gate.device_id === deviceId) && gateMeetsRequirement(gateFact(gate), wait, wanted));
  return any.length ? { any: any.slice(0, GATE_LIMITS.gates).map(g => g.id), timeout_s: GATE_LIMITS.defaultTimeout, on_timeout: 'deny', ...wait } : null;
}

/** Does an entry of the grant already ask for this now? An approval that may be reused is not about this request. */
async function metByGrant(tx, candidate, wanted) {
  if (!candidate.gates || candidate.gates_reuse_s) return undefined;
  return meetsPolicy(candidate.gates, { all: [wanted] }, await loadGates(tx, candidate.gates.flatMap(e => e.any))).met?.[0];
}

/**
 * What this decision needs beyond the candidate's gates: `extras`, one per requirement, each with
 * its request (`req`) once there is one or the `entry` to open one with, and `held`, the grant's
 * entry that meets a requirement. `index` counts the site's list; it is null for a requirement of
 * an earlier question about the same thing, which stands until its request ends. `missing` lists
 * requirements that no gate of the account can meet.
 */
export async function extraProof(account, { tx, cred, request, subject, after, now }, candidate) {
  const wanted = request.extra_gates ?? []; const extras = []; const held = {}; const missing = [];
  for (const [index, requirement] of wanted.entries()) {
    const req = await findRequest(tx, { ...subject, signature: extraSignature(requirement) }, now);
    if (req) { extras.push({ index, requirement, req }); continue; }
    const met = await metByGrant(tx, candidate, requirement);
    if (met !== undefined) { held[met] = index; continue; }
    const entry = await entryFor(tx, requirement, cred.device_id);
    if (entry) extras.push({ index, requirement, entry }); else missing.push(index);
  }
  for (const req of await liveExtras(tx, subject, now)) if (!extras.some(e => e.req?.id === req.id)) extras.push({ index: null, requirement: req.extra, req });
  for (const { req } of extras) if (req) await account.refreshed(tx, req, now, after.byTimeout);
  return { extras, held, missing };
}

/** Keep approvals already given until the ones still awaited can arrive: they were for this one request, and are used once. */
export async function keepApprovals(tx, requests) {
  const until = Math.max(...requests.filter(r => !r.outcome).map(lastDeadline)) + APPROVED_TTL_MS;
  for (const req of requests) {
    const kept = checksHoldUntil(req, until);
    if (req.outcome !== 'allow' || req.reuse_s || req.approved_until >= kept) continue;
    req.approved_until = kept;
    await tx.put(requestKey(req.id), req);
  }
}

/** Open the requests that are not open yet. Null when a gate was asked too often: then none stays. */
export async function openExtras(account, { tx, cred, subject, request, now }, extras) {
  const opened = [];
  for (const extra of extras.filter(e => !e.req)) {
    const req = await account.openGateRequest(tx, cred, { ...subject, extra: extra.requirement, payer: request.caller }, { gates: [extra.entry], fail_open: false }, now);
    if (req.rate_limited) { await dropRequests(tx, opened); return null; }
    extra.req = req; opened.push(req);
  }
  return opened;
}

export async function dropRequests(tx, requests) { for (const req of requests) await tx.delete(requestKey(req.id)); }

/**
 * Charge whoever pays for a request: this account within its own object, or the site that asked
 * for more proof. `self` is this account's id.
 */
export async function chargePayer(account, payer, self, item, now) {
  if (payer === self) return account.tx(tx => charge(tx, item, now));
  return rpc(account.env.ACCOUNTS, payer, 'charge', item);
}

/**
 * Have the site pay for the extra requests it caused, before any gate hears of them. A site that
 * cannot pay gets the refusal, and nothing is asked in its name.
 */
export async function payForExtras(account, requests, self, now) {
  const amount = requests.reduce((sum, req) => sum + req.owed, 0);
  if (!amount) return;
  try { await chargePayer(account, requests[0].payer, self, { kind: 'gate', amount, aggregate: true }, now); }
  catch (error) {
    await account.tx(tx => dropRequests(tx, requests));
    throw error;
  }
}

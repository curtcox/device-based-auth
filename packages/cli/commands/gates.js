/** Gates and confirmation (task B7): `dba confirm`, `dba gates` and `dba approvals`. */
import { inspectCredential } from '@devicebasedauth/verify';
import { UsageError, ApiError } from '../errors.js';
import { secondsOption } from '../args.js';
import { DEFAULT_APPROVAL_WAIT_SECONDS } from '../approval-wait.js';
import { relativeTime, autoRenewEnabled } from '../credentials.js';
import { needsConfirmation, currentConfirmation, waitForConfirmation, formatGateList, formatGateUses, gateInputFromOptions, describeGateRequest, answerFor } from '../gates.js';
import { requestChange, reportChange } from './changes.js';
import { out, note, readTextFile, writePrivate, usableDevice, accountAuth } from './profile.js';

/**
 * Ask this credential's gates to confirm it, wait, and save the confirmation. Says on stderr who
 * must approve while it waits. Throws when the gates deny or the wait ends.
 */
async function obtainConfirmation(profile, device, waitSeconds) {
  const result = await waitForConfirmation(profile.client, device, {
    waitSeconds,
    onPending: req => {
      note(`Waiting for this device's gates to confirm it (request ${req.id}${req.number ? `, number ${req.number}` : ''}; giving up ${relativeTime(Math.floor(Date.now() / 1000) + waitSeconds)})…`);
      if (req.approve_url) note(`Approve with a code or security key at ${req.approve_url}`);
    }
  });
  if (result.status === 'denied') throw new ApiError('The gates refused to confirm this device.', result.code || 'gate_denied');
  if (result.status !== 'confirmed') throw new ApiError('Gave up waiting for the gates to confirm this device.', 'confirmation_timeout');
  await writePrivate(profile.paths.confirmation, `${result.confirmation}\n`);
  return result;
}

/**
 * The confirmation to send with a request, for credentials that need one: the saved one while it
 * is current, else a new one (waiting for the gates) unless DBA_AUTO_CONFIRM=0. Credentials
 * without `confirm` need none.
 */
export async function usableConfirmation(profile, device) {
  const payload = inspectCredential(device.credential).payload;
  if (!needsConfirmation(payload)) return null;
  const saved = currentConfirmation(await readTextFile(profile.paths.confirmation), payload);
  if (saved) return saved;
  if (!autoRenewEnabled({ env: { DBA_AUTO_RENEW: process.env.DBA_AUTO_CONFIRM } })) {
    note('dba: this credential needs a current confirmation and has none; run `dba confirm` (sites will refuse it until then).');
    return null;
  }
  return (await obtainConfirmation(profile, device, DEFAULT_APPROVAL_WAIT_SECONDS)).confirmation;
}

/** `dba confirm`: ask this credential's gates to confirm it is still trusted, and save the confirmation. */
export async function confirm(profile, { options }) {
  const waitSeconds = secondsOption(options.wait, 'wait') ?? DEFAULT_APPROVAL_WAIT_SECONDS;
  const device = await usableDevice(profile);
  const payload = inspectCredential(device.credential).payload;
  if (!needsConfirmation(payload)) throw new UsageError(`${payload.cid} was not issued with "confirm": it needs no confirmation.`);
  const result = await obtainConfirmation(profile, device, waitSeconds);
  out(`Confirmed ${payload.cid} until ${new Date(result.expires_at * 1000).toISOString()} (${relativeTime(result.expires_at)})${result.by_timeout ? ', by timeout (no gate answered)' : ''}.`);
  out(`Saved ${profile.paths.confirmation}; \`dba headers\` and \`dba curl\` send it as DBA-Confirmation.`);
}

/**
 * Make a gate change, or, when this credential may not make it alone, ask the owner to approve
 * exactly that and wait. Answers the change's result, or the exit status once the owner was asked.
 */
async function changeOrAsk(profile, auth, options, { method, path, body, kind, params = body }) {
  // A passkey is registered in the owner's browser, so there is nothing to do directly.
  if (params?.kind !== 'webauthn') try { return await profile.client.request(method, path, { ...auth, ...(body ? { body } : {}) }); } catch (error) {
    if (error.code !== 'reverification_required' || error.body?.change_request?.kind !== kind) throw error;
  }
  const change = await requestChange(profile, auth, { kind, params, waitSeconds: secondsOption(options.wait, 'wait') });
  if (change.status === 'applied' && change.result?.state === 'pending') note('Approved. The gate is active once its passkey is registered in that browser.');
  return reportChange(change, options);
}

const json = (value, indent = 2) => out(JSON.stringify(value, null, indent));

async function listGates(profile, { options }) {
  const { items } = await profile.client.request('GET', '/api/v1/gates', await accountAuth(profile, 'gates:read'));
  if (options.json) return json({ items });
  for (const line of formatGateList(items)) out(line);
}

async function addGate(profile, { options }) {
  const body = gateInputFromOptions(options);
  const auth = await accountAuth(profile, 'gates:write');
  const created = await changeOrAsk(profile, auth, options, { method: 'POST', path: '/api/v1/gates', body, kind: 'gate_add' });
  if (typeof created === 'number') return created;
  if (options.json) return json(created);
  out(`Added gate ${created.id} (${created.kind}, ${created.state ?? 'active'}). Name it in grants: "require": { "gates": [{ "any": ["${created.id}"] }] }`);
}

async function testGate(profile, { options, id, path }) {
  const result = await profile.client.request('POST', `${path}/test`, { ...await accountAuth(profile, 'gates:write'), body: {} });
  if (options.json) return json(result);
  if (!result.delivered) throw new ApiError(`${id} did not answer the test: ${result.status ? `HTTP ${result.status}` : result.error || 'no answer'}.`, 'gate_test_failed');
  out(`${id} answered HTTP ${result.status}${result.decision ? ` with "${result.decision}" (a test decides nothing)` : ''}.`);
}

async function removeGate(profile, { options, id, path }) {
  const auth = await accountAuth(profile, 'gates:write');
  const removed = await changeOrAsk(profile, auth, options, { method: 'DELETE', path, kind: 'gate_remove', params: { gate: id } });
  if (typeof removed === 'number') return removed;
  out(`Removed gate ${id}. Requests that needed only it are now denied.`);
}

async function showGate(profile, { options, path }) {
  const gate = await profile.client.request('GET', path, await accountAuth(profile, 'gates:read'));
  if (options.json) return json(gate);
  for (const line of formatGateList([gate])) out(line);
  for (const line of formatGateUses(gate.used_by)) out(line);
}

const GATE_COMMANDS = { list: { run: listGates }, show: { run: showGate, needsId: true }, add: { run: addGate }, test: { run: testGate, needsId: true }, remove: { run: removeGate, needsId: true } };

/** `dba gates`: list, show, add, test and remove the account's gates. */
export async function gatesCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  if (!Object.hasOwn(GATE_COMMANDS, sub)) throw new UsageError(`Unknown gates command "${sub}" (list, show, add, test, remove)`);
  const { run, needsId } = GATE_COMMANDS[sub];
  if (needsId && !id) throw new UsageError(`Usage: dba gates ${sub} GATE`);
  const code = await run(profile, { options, id, path: `/api/v1/gates/${encodeURIComponent(id ?? '')}` });
  if (typeof code === 'number') return code;
}

/** Answer a group invite: this account answers as a member of the asker's group (todo/group_gate.md). */
async function answerInvite(profile, device, { id, decision, options }) {
  const result = await profile.client.request('POST', `/api/v1/group-invites/${encodeURIComponent(id)}/answer`, { device, body: { decision, ...(options.number !== undefined ? { number: String(options.number) } : {}) } });
  return { result, outcome: `: the request is now ${result.status}` };
}

/** Answer a gate request as this device's gate. */
async function answerGateRequest(profile, device, { id, decision, options }) {
  const entry = options.entry === undefined ? undefined : Number(options.entry);
  if (entry !== undefined && !(Number.isSafeInteger(entry) && entry >= 0 && entry < 3)) throw new UsageError('--entry must be 0, 1 or 2');
  const path = `/api/v1/gate-requests/${encodeURIComponent(id)}`;
  const req = await profile.client.request('GET', path, { device });
  const body = answerFor(req, { decision, entry, number: options.number });
  const result = await profile.client.request('POST', `${path}/answer`, { device, body });
  return { result, outcome: result.status === 'pending' ? ' (other gates must still answer)' : `: the request is now ${result.status}` };
}

async function answerRequest(profile, device, { id, decision, options }) {
  if (!id) throw new UsageError(`Usage: dba approvals ${decision} REQUEST`);
  const answer = id.startsWith('ginv_') ? answerInvite : answerGateRequest;
  const { result, outcome } = await answer(profile, device, { id, decision, options });
  if (options.json) return json(result);
  out(`${decision === 'allow' ? 'Allowed' : 'Denied'} ${id}${outcome}.`);
}

/** What waits for this device now: { items, invites, waiting }. */
async function readWaiting(profile, device) {
  const { items } = await profile.client.request('GET', '/api/v1/gate-requests', { device });
  const invites = (await profile.client.request('GET', '/api/v1/group-invites', { device })).items.filter(i => !i.answered);
  return { items, invites, waiting: items.filter(r => r.status === 'pending' && r.answer_as?.length) };
}

function describeWaiting(req) {
  return [...describeGateRequest(req), `  Answer: dba approvals allow ${req.id}${req.number ? '' : ' --number NN'}   (or deny)`];
}

/** List what waits, or with --watch keep listing what is new. */
async function listApprovals(profile, device, options) {
  const seen = new Set();
  const fresh = rows => rows.filter(r => !seen.has(r.id));
  for (;;) {
    const { items, invites, waiting } = await readWaiting(profile, device);
    if (options.json) json(options.watch ? fresh([...waiting, ...invites]) : { items, invites }, options.watch ? 0 : 2);
    else {
      if (!options.watch && !waiting.length && !invites.length) out('Nothing is waiting for this device.');
      for (const line of [...fresh(invites).flatMap(describeInvite), ...fresh(waiting).flatMap(describeWaiting)]) out(line);
    }
    for (const req of [...waiting, ...invites]) seen.add(req.id);
    if (!options.watch) return;
    await new Promise(resolve => setTimeout(resolve, 5000));
  }
}

/** `dba approvals`: gate requests this device can answer as a dba-device gate; allow or deny one. */
export async function approvals(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  const device = await usableDevice(profile);
  if (sub === 'allow' || sub === 'deny') return answerRequest(profile, device, { id, decision: sub, options });
  if (sub !== 'list') throw new UsageError(`Unknown approvals command "${sub}" (list, allow, deny)`);
  return listApprovals(profile, device, options);
}

/** A group invite as `dba approvals` prints it (every field is another account's text: shown plainly). */
function describeInvite(i) {
  const who = `${i.asker?.provider} ${i.asker?.display?.login ?? i.asker?.display?.upn ?? i.asker?.display?.email ?? i.asker?.subject}`;
  return [
    `${i.id}  ${who} asks "${i.label}" (${i.n} must approve) to allow ${i.action}${i.resource ? ` on ${i.resource}` : ''} at ${i.audience}`,
    `  Answer: dba approvals allow ${i.id}${['sign_in', 'dashboard', 'settings', 'reverify', 'recover'].includes(i.purpose) ? ' --number NN' : ''}   (or deny)`
  ];
}

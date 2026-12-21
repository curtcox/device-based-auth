/** `dba changes` (^owner-approved-changes): ask the account owner to approve one exact change, and wait. */
import { setTimeout as sleep } from 'node:timers/promises';
import { UsageError } from '../errors.js';
import { secondsOption } from '../args.js';
import { DEFAULT_APPROVAL_WAIT_SECONDS, approvalWindow } from '../approval-wait.js';
import { relativeTime } from '../credentials.js';
import { out, note, accountAuth } from './profile.js';

const PATH = '/api/v1/change-requests';
const WAITING = ['pending', 'approved', 'applying'];
const MIN_WINDOW = 60;

/** One line about a change. */
export const describeChange = c => `${c.id}  ${c.status}${c.status === 'pending' ? ` (expires ${relativeTime(Math.floor(c.expires_at / 1000))})` : ''}  ${c.summary}${c.error ? `: ${c.error.message}` : ''}`;

/** Read a change until the owner has decided and it is made, or `waitSeconds` pass. Each read is charged. */
export async function waitForChange(client, auth, id, { waitSeconds, interval = 3, pause = sleep, now = Date.now }) {
  const until = now() + waitSeconds * 1000;
  for (let wait = interval; ; wait = Math.min(wait * 1.5, 30)) {
    const change = await client.request('GET', `${PATH}/${encodeURIComponent(id)}`, auth);
    if (!WAITING.includes(change.status) || now() >= until) return change;
    await pause(Math.min(wait * 1000, Math.max(0, until - now())));
  }
}

/** Ask for a change, say where to approve it, and wait for the outcome. */
export async function requestChange(profile, auth, { kind, params, waitSeconds = DEFAULT_APPROVAL_WAIT_SECONDS, pause, onAsked }) {
  const made = await profile.client.request('POST', PATH, { ...auth, body: { kind, params, wait_seconds: Math.max(MIN_WINDOW, approvalWindow(waitSeconds)) } });
  await onAsked?.(made);
  note(`Asked the account owner: ${made.summary}.`);
  note(`Approve it at ${made.gate_request?.approve_url ?? made.approve_url}${made.gate_request?.approve_url ? ` or ${made.approve_url}` : ''}`);
  note(`Waiting (change ${made.id}). Stop at any time; \`dba changes show ${made.id}\` says what became of it.`);
  return waitForChange(profile.client, auth, made.id, { waitSeconds, pause });
}

/** Print the outcome; the exit status is 0 when made, 3 while it still waits, and 1 otherwise. */
export function reportChange(change, { json } = {}) {
  if (json) out(JSON.stringify(change, null, 2)); else out(describeChange(change));
  return change.status === 'applied' ? 0 : WAITING.includes(change.status) ? 3 : 1;
}

/**
 * Make a change, or, when this credential may not make it alone, ask the owner to approve exactly
 * that and wait. Answers the change's own result, or the exit status once the owner was asked.
 * `direct: false` always asks; `onAnswer` sees how an asked-for change stands before it is printed.
 */
export async function changeOrAsk(profile, auth, options, { method, path, body, kind, params = body, direct = true, onAnswer }) {
  if (direct) try { return await profile.client.request(method, path, { ...auth, ...(body ? { body } : {}) }); } catch (error) {
    if (error.code !== 'reverification_required' || error.body?.change_request?.kind !== kind) throw error;
  }
  const change = await requestChange(profile, auth, { kind, params, waitSeconds: secondsOption(options.wait, 'wait') });
  onAnswer?.(change);
  return reportChange(change, options);
}

export async function changesCommand(profile, { options, positionals }) {
  const [sub = 'list', arg] = positionals;
  if (sub === 'request') {
    if (!arg || !options.params) throw new UsageError('Usage: dba changes request KIND --params JSON [--wait SECONDS]');
    let params; try { params = JSON.parse(options.params); } catch { throw new UsageError('--params must be JSON, for example {"gate":"gate_…"}'); }
    const auth = await accountAuth(profile, 'the scope the change needs');
    return reportChange(await requestChange(profile, auth, { kind: arg, params, waitSeconds: secondsOption(options.wait, 'wait') }), options);
  }
  const auth = await accountAuth(profile, 'the scope the change needed');
  if (sub === 'show') {
    if (!arg) throw new UsageError('Usage: dba changes show ID [--wait SECONDS]');
    return reportChange(await waitForChange(profile.client, auth, arg, { waitSeconds: secondsOption(options.wait, 'wait') ?? 0 }), options);
  }
  if (sub !== 'list') throw new UsageError(`Unknown changes command "${sub}" (list, request, show)`);
  const { items } = await profile.client.request('GET', PATH, auth);
  if (options.json) { out(JSON.stringify({ items }, null, 2)); return 0; }
  if (!items.length) out('This credential has asked for no changes.');
  for (const item of items) out(describeChange(item));
  return 0;
}


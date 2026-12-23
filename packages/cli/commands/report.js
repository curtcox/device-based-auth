/** `dba report`, and the offer to report made after a command breaks. */
import { readFileSync } from 'node:fs';
import { Reporter } from '../vendor/subetha-reports/reports.js';
import { broke, createRecorder, recordingFetch } from '../problem-recorder.js';
import { reportProblem, terminal } from '../problem-report.js';
import { UsageError, ApiError } from '../errors.js';
import { note } from './profile.js';

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
/** Commands someone runs to get in, or to let a device in. */
const CEREMONIES = new Set(['enroll', 'signup', 'recover', 'sign-in', 'confirm', 'approvals', 'import', 'renew']);
const send = globalThis.fetch;
let current = null;

/**
 * Record what a command does, in memory. Its arguments are never kept: they are only looked for, so
 * that a code or credential given on the command line is also removed from what the person writes.
 */
export function recordCommand(profile, command, args) {
  const given = args.flatMap(arg => [arg, arg.slice(arg.indexOf('=') + 1)]).filter(text => text.length >= 8);
  const recorder = createRecorder({
    Reporter, app: 'dba', version, fetch: send,
    secrets: () => [...given, process.env.DBA_API_KEY?.trim()],
    // Nothing is kept on this machine for reports, so each run counts as a new device.
    storage: { getItem: () => null, setItem() {} }
  });
  recorder.step('command', { command, node: process.version, platform: process.platform, arch: process.arch });
  globalThis.fetch = recordingFetch({ recorder, origin: new URL(profile.origin).origin, fetch: send });
  current = { recorder, command, origin: profile.origin };
}

/** `dba report`: say what is wrong, with nothing having failed just now. */
export async function reportCommand() {
  const io = terminal();
  if (!io) throw new UsageError('dba report shows you what it would send and asks, so it needs a terminal with you at it.');
  await reportProblem({ ...current, io, fetch: send });
}

/** After a failure: offer a report, unless it was an answer rather than something that broke. */
export async function offerReport(error) {
  if (!current || error instanceof UsageError) return;
  const unforeseen = !(error instanceof ApiError);
  if (!unforeseen && !broke(error, CEREMONIES.has(current.command))) return;
  current.recorder.error(error);
  const io = terminal();
  if (!io) return;
  note('');
  await reportProblem({ ...current, io, fetch: send, offer: true });
}

#!/usr/bin/env node
/**
 * dba: enroll this machine as a device on devicebasedauth.org, then use its credential.
 * Node 22+, no dependencies beyond @devicebasedauth/verify. The logic lives in lib.js; the
 * commands in commands/ only touch files, stdin/stdout and child processes. This file parses
 * the command line, runs the command and reports errors.
 */
import { UsageError, ApiError } from './errors.js';
import { parseArgs, splitCommand, splitProgram } from './args.js';
import { HELP } from './commands/help.js';
import { out, note, loadProfile } from './commands/profile.js';
import { enroll, importCredential, renew, revoke } from './commands/enroll.js';
import { status, inspect, headers, sign, curl, token, statement, certificate, list } from './commands/credential.js';
import { confirm, gatesCommand, approvals } from './commands/gates.js';
import { balances } from './commands/balances.js';
import { siteEvents } from './commands/site-events.js';
import { enrollmentTokensCommand } from './commands/enrollment-tokens.js';
import { signup, recover } from './commands/account.js';
import { workloadCommand } from './commands/workload.js';
import { claude } from './commands/claude.js';
import { enhanceCheck } from './commands/enhance.js';
import { mcpCommand } from './commands/mcp.js';
import { openaiCommand } from './commands/openai.js';
import { agentKeyCommand } from './commands/agent-key.js';
import { relay } from './commands/relay.js';
import { addressListsCommand } from './commands/address-lists.js';
import { areaListsCommand, hoursListsCommand } from './commands/named-lists.js';
import { locationCommand } from './commands/location.js';
import { audiencesCommand } from './commands/audiences.js';
import { rolesCommand, whoCanCommand } from './commands/roles.js';
import { signInCommand } from './commands/sign-in.js';
import { peerCommand } from './commands/peer.js';
import { messageCommand } from './commands/message.js';
import { keysCommand } from './commands/keys.js';
import { changesCommand } from './commands/changes.js';
import { caCommand } from './commands/ca.js';
import { netCommand } from './commands/net.js';
import { recordCommand, reportCommand, offerReport } from './commands/report.js';

const COMMANDS = {
  enroll: { values: ['name', 'kind', 'lifetime', 'wait', 'token', 'invitation', 'account', 'site', 'link-home', 'key-store', 'confirm-every', 'confirm-timeout', 'confirm-on-timeout'], repeatable: ['aud', 'grant', 'action', 'confirm-by'], booleans: ['print-request', 'force', 'resume', 'any-account'] },
  signup: { values: ['deposit', 'name', 'kind', 'wait', 'key-store'], booleans: ['accept-terms', 'force', 'resume', 'no-recovery-codes'] },
  recover: { values: ['account', 'code', 'email', 'via', 'name', 'kind', 'wait', 'key-store'], booleans: ['force', 'resume'] },
  status: { booleans: ['online', 'json'] },
  whoami: { booleans: ['online', 'json'] },
  inspect: { booleans: ['json'] },
  import: {},
  headers: {},
  sign: {},
  token: { values: ['aud'] },
  statement: { values: ['aud', 'payload'] },
  roles: { values: ['name', 'max', 'devices', 'wait'], booleans: ['json'] },
  'who-can': { values: ['device'], booleans: ['json'] },
  'sign-in': { values: ['wait'], booleans: ['json'] },
  peer: { values: ['port', 'host', 'peer', 'action', 'res', 'audience', 'as'], booleans: ['once', 'json', 'lan', 'qr', 'ble'] },
  message: { values: ['act', 'res', 'to', 'via', 'body', 'ttl', 'audience', 'as', 'peer'], booleans: ['json', 'lan', 'qr', 'ble'] },
  certificate: { values: ['lifetime', 'ca'] },
  renew: { booleans: ['rotate', 'if-due'] },
  revoke: {},
  balances: { values: ['wait'], booleans: ['json', 'fresh'] },
  'site-events': { values: ['topic', 'budget', 'wait'], booleans: ['json'] },
  list: { values: ['status', 'audience', 'device'], booleans: ['all', 'json'] },
  confirm: { values: ['wait'] },
  approvals: { values: ['entry', 'number', 'method', 'reason'], booleans: ['watch', 'json'] },
  gates: { values: ['kind', 'label', 'device', 'url', 'public-jwk', 'purpose', 'wait'], booleans: ['json'] },
  workload: { values: ['policy', 'source', 'lifetime', 'audience', 'file', 'wait'], booleans: ['print', 'bearer', 'json'] },
  claude: { values: ['vault', 'resource', 'scope'], booleans: ['print', 'json'] },
  mcp: { values: ['site'], booleans: ['windows-manifest'] },
  openai: { values: ['month', 'project', 'openai-origin', 'auth-origin', 'client-id', 'scope', 'key-store', 'kind', 'model'], booleans: ['openai-only', 'json'] },
  'enhance-check': { booleans: ['strict', 'json'] },
  'agent-key': { values: ['name', 'days', 'cap'], repeatable: ['action', 'website'], booleans: ['json', 'shared-websites'] },
  relay: { values: ['upstream', 'port', 'host'] },
  'address-lists': { values: ['name', 'cidrs', 'file', 'wait'], booleans: ['json'] },
  'area-lists': { values: ['name', 'circles', 'file', 'wait'], booleans: ['json'] },
  'hours-lists': { values: ['name', 'tz', 'windows', 'file', 'wait'], booleans: ['json'] },
  ca: { values: ['label', 'cn', 'o', 'out', 'file'], repeatable: ['audience'], booleans: ['json'] },
  net: { values: ['samples'], booleans: ['json'] },
  keys: { values: ['name', 'scopes', 'out', 'wait'], repeatable: ['aud'], booleans: ['json'], runs: true },
  'enrollment-tokens': { values: ['name', 'lifetime', 'max-uses', 'days', 'out', 'wait'], repeatable: ['aud', 'grant', 'action'], booleans: ['json'], runs: true },
  changes: { values: ['params', 'wait'], booleans: ['json'] },
  audiences: { values: ['wait', 'digest', 'account'], booleans: ['json', 'preview', 'allow', 'accept', 'end'] },
  location: { values: ['inside', 'tag', 'device-at', 'samples', 'file', 'checks', 'wait'], booleans: ['away', 'json'] },
  report: {},
  help: {}
};
const GLOBAL = { values: ['profile', 'origin'], booleans: ['help', 'no-renew'] };

// `dba status | head -2` closes the pipe early; that is the reader's choice, not an error.
process.stdout.on('error', error => { if (error.code === 'EPIPE') process.exit(process.exitCode ?? 0); else throw error; });

const HANDLERS = { relay, report: reportCommand, changes: changesCommand, message: messageCommand, peer: peerCommand, 'sign-in': signInCommand, roles: rolesCommand, 'who-can': whoCanCommand, keys: keysCommand, 'enrollment-tokens': enrollmentTokensCommand, 'address-lists': addressListsCommand, 'area-lists': areaListsCommand, 'hours-lists': hoursListsCommand, ca: caCommand, net: netCommand, location: locationCommand, audiences: audiencesCommand, balances, 'site-events': siteEvents, list, confirm, approvals, gates: gatesCommand, enroll, signup, recover, status, whoami: status, inspect, import: importCredential, headers, sign, token, statement, certificate, renew, revoke, workload: workloadCommand, claude, mcp: mcpCommand, openai: openaiCommand, 'enhance-check': enhanceCheck, 'agent-key': agentKeyCommand };

async function main(argv) {
  const { globals, command, rest } = splitCommand(argv);
  if (!command || command === 'help' || (globals.help && command !== 'curl')) { out(HELP); return 0; }
  const spec = COMMANDS[command];
  if (!spec && command !== 'curl') throw new UsageError(`Unknown command "${command}"`);
  if (command === 'curl') {
    const profile = await loadProfile(globals);
    recordCommand(profile, command, rest);
    return curl(profile, rest);
  }
  // `runs`: what follows `--` is another program's command line.
  const { own, command: program } = spec.runs ? splitProgram(rest) : { own: rest };
  const parsed = parseArgs(own, { values: [...(spec.values || []), ...GLOBAL.values], booleans: [...(spec.booleans || []), ...GLOBAL.booleans], repeatable: spec.repeatable || [] });
  if (parsed.options.help) { out(HELP); return 0; }
  for (const name of [...GLOBAL.values, 'no-renew']) if (parsed.options[name] !== undefined) globals[name] = parsed.options[name];
  // A command may return its exit status (dba audiences apply: 3 when someone must act).
  const profile = await loadProfile(globals);
  recordCommand(profile, command, argv);
  const code = await HANDLERS[command](profile, { ...parsed, program });
  return Number.isInteger(code) ? code : process.exitCode ?? 0;
}

main(process.argv.slice(2)).then(code => { process.exitCode = code; }, async error => {
  process.exitCode = 1;
  if (error instanceof UsageError) note(`dba: ${error.message}\nRun \`dba help\` for usage.`);
  else if (error instanceof ApiError) note(`dba: ${error.message}${error.code ? ` (${error.code})` : ''}`);
  else note(`dba: ${error.stack || error.message}`);
  await offerReport(error);
});

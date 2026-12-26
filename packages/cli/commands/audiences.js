/**
 * `dba audiences plan|apply|status FILE` (done/staged_provisioning.md SP3): bring one audience to
 * the state a file in the site's repository describes, as far as this credential may, and say
 * what is left for the owner. Every run reads the current state first, so `apply` resumes.
 *
 * Exit status: 0 when nothing is left, 3 when someone must act (publish a proof, add a gate, approve a change, make a
 * change beyond this credential's spending limit), 2 when it cannot be done as asked.
 */
import { UsageError } from '../errors.js';
import { pause } from '../pause.js';
import { accountAuth, out, readTextFile } from './profile.js';
import { parseDesired, planSteps, formatSteps } from '../audiences-plan.js';
import { takeoverCommand } from './takeover.js';
import { delegateCommand } from './delegate.js';
import { assessAudience, applyAudienceOnce, exitFor, proofLines, NEEDS_ACTION, BLOCKED } from '../audiences-run.js';

const USAGE = 'dba audiences plan FILE | apply FILE [--wait SECONDS] | status FILE | setup DOMAIN [--preview] [--digest DIGEST] | takeover [DOMAIN] [--end | --allow] | delegate [DOMAIN --account ACCOUNT | --accept | --end]';
export { NEEDS_ACTION, BLOCKED, exitFor };

/** The proof file as published now (the CLI fetches it itself, so it works before the audience exists). */
async function fetchProof(url, fetcher) {
  try {
    const response = await fetcher(url, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(5000) });
    if (!response.ok) return null;
    return JSON.parse((await response.text()).slice(0, 4096));
  } catch { return null; }
}

/** The API through this profile's client: with the account credential, or none for public reads. */
function requester(client, auth) {
  return (method, path, { body, auth: signed = true } = {}) => client.request(method, path, signed ? { ...auth, ...(body ? { body } : {}) } : {});
}

/** Read everything the steps depend on. */
export async function assess(client, desired, auth, { fetcher, withPrice = false } = {}) {
  fetcher ??= (...a) => globalThis.fetch(...a);
  return assessAudience(requester(client, auth), desired, { fetchProof: url => fetchProof(url, fetcher), withPrice, origin: client.origin });
}

const SETUP_LINES = {
  registered: r => `Registered ${r.name}.`,
  updated: r => `Updated ${r.name}: ${Object.keys(r.changes).join(', ')}.`,
  current: r => `${r.name} is registered and matches its setup file.`,
  ready: r => `${r.name} can be registered:\n${JSON.stringify(r.audience, null, 2)}`,
  review: r => `${r.name} is registered, and its setup file differs:\n${JSON.stringify(r.changes, null, 2)}\nApply exactly these changes with: dba audiences setup ${r.name} --digest ${r.digest}`,
  registered_elsewhere: r => `${r.name} is registered to another account. If you run it, take it over with: dba audiences takeover ${r.name}${r.link_url ? ` Connect your own account there: ${r.link_url}` : ''}`,
  account_not_listed: r => `${r.url} does not list your account. The site's operator adds "${r.account}" to its accounts.`,
  unsupported: r => `${r.name} cannot be set up from ${r.url} (${r.reason}${r.detail ? `: ${r.detail}` : ''}). Use dba audiences apply FILE instead.`
};

/** `dba audiences setup DOMAIN`: register or update a site from the setup file it publishes. */
async function setupCommand(profile, name, options) {
  if (!name) throw new UsageError(`Usage: ${USAGE}`);
  const result = await profile.client.request('POST', `/api/v1/audiences/${encodeURIComponent(name.toLowerCase())}/setup`, {
    ...await accountAuth(profile, 'audiences:write'),
    body: { ...(options.preview ? { preview: true } : {}), ...(options.digest ? { digest: options.digest } : {}) }
  });
  out(options.json ? JSON.stringify(result, null, 2) : SETUP_LINES[result.outcome]?.(result) ?? JSON.stringify(result));
  if (['registered', 'updated', 'current'].includes(result.outcome)) return 0;
  return ['ready', 'review', 'account_not_listed'].includes(result.outcome) ? NEEDS_ACTION : BLOCKED;
}

/** The commands that take a domain, not a file. */
const DOMAIN_COMMANDS = { setup: setupCommand, takeover: takeoverCommand, delegate: delegateCommand };

/** `plan` and `status`: what is done and what is left, and for `plan` the price and the proof to publish. */
async function showSteps(client, desired, auth, { json, plan, file, fetcher }) {
  const state = await assess(client, desired, auth, { withPrice: plan, fetcher });
  const steps = planSteps(desired, state);
  if (json) out(JSON.stringify({ name: desired.name, account: state.account, steps, ...(state.price !== undefined ? { price_microdollars: state.price } : {}) }, null, 2));
  else {
    const needsProof = plan && steps.some(s => s.step === 'domain proof' && s.state === 'todo');
    for (const line of [...formatSteps(desired, steps, { price: state.price }), ...(needsProof ? proofLines(state, `run dba audiences apply ${file}`) : [])]) out(line);
  }
  return exitFor(steps);
}

/** `dba audiences plan|apply|status FILE` and `dba audiences setup|takeover|delegate DOMAIN`. */
export async function audiencesCommand(profile, { options, positionals }, { sleep = pause, fetcher } = {}) {
  const [sub, file] = positionals;
  if (Object.hasOwn(DOMAIN_COMMANDS, sub)) return DOMAIN_COMMANDS[sub](profile, file, options);
  if (!['plan', 'apply', 'status'].includes(sub) || !file) throw new UsageError(`Usage: ${USAGE}`);
  const text = await readTextFile(file);
  if (text === null || text === undefined) throw new UsageError(`Cannot read ${file}`);
  const desired = parseDesired(text);
  const auth = await accountAuth(profile, 'audiences:write');
  const client = profile.client;
  if (sub !== 'apply') return showSteps(client, desired, auth, { json: options.json, plan: sub === 'plan', file, fetcher });
  const wait = options.wait === undefined ? 0 : Number(options.wait);
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 345600) throw new UsageError('--wait must be 0–345600 seconds');
  const until = Date.now() + wait * 1000;
  for (let passes = 0; passes < 1000; passes++) {
    const code = await applyAudienceOnce(requester(client, auth), desired, await assess(client, desired, auth, { fetcher }), { say: out, again: `run dba audiences apply ${file} again`, askSeconds: Math.max(900, wait) });
    if (code === null) continue;
    if (code !== NEEDS_ACTION || Date.now() >= until) return code;
    out(`Waiting (until ${new Date(until).toISOString()}); checking again in 15 seconds…`);
    await sleep(15000);
  }
  return NEEDS_ACTION;
}

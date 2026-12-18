/**
 * `dba audiences plan|apply|status FILE` (done/staged_provisioning.md SP3): bring one audience to
 * the state a file in the site's repository describes, as far as this credential may, and say
 * what is left for the owner. Every run reads the current state first, so `apply` resumes.
 *
 * Exit status: 0 when nothing is left, 3 when someone must act (publish a proof, add a gate, make a
 * change beyond this credential's spending limit), 2 when it cannot be done as asked.
 */
import { UsageError } from '../errors.js';
import { out, readTextFile } from './profile.js';
import { accountAuth } from './named-lists.js';
import { parseDesired, planSteps, formatSteps } from '../audiences-plan.js';
import { assessAudience, applyAudienceOnce, exitFor, proofLines, NEEDS_ACTION, BLOCKED } from '../audiences-run.js';

const USAGE = 'dba audiences plan FILE | apply FILE [--wait SECONDS] | status FILE';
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
      if (sub === 'plan' && steps.some(s => s.step === 'domain proof' && s.state === 'todo')) for (const line of proofLines(state, `run dba audiences apply ${file}`)) out(line);
    }
    return exitFor(steps);
  }
  const wait = options.wait === undefined ? 0 : Number(options.wait);
  if (!Number.isSafeInteger(wait) || wait < 0 || wait > 345600) throw new UsageError('--wait must be 0–345600 seconds');
  const until = Date.now() + wait * 1000;
  for (let passes = 0; passes < 1000; passes++) {
    const code = await applyAudienceOnce(requester(client, auth), desired, await assess(client, desired, auth, { fetcher }), { say: out, again: `run dba audiences apply ${file} again` });
    if (code === null) continue;
    if (code !== NEEDS_ACTION || Date.now() >= until) return code;
    out(`Waiting (until ${new Date(until).toISOString()}); checking again in 15 seconds…`);
    await sleep(15000);
  }
  return NEEDS_ACTION;
}

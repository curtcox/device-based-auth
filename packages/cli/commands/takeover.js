/**
 * `dba audiences takeover [DOMAIN]`: take over a site you run that another account registered, or
 * answer a request for one of yours. Exit status: 0 when done, 3 while something is left to do.
 */
import { UsageError } from '../errors.js';
import { accountAuth, out } from './profile.js';
import { changeOrAsk } from './changes.js';
import { proofLines, NEEDS_ACTION } from '../audiences-run.js';

const PATH = '/api/v1/audience-takeovers';
const when = ms => new Date(ms).toISOString();
const STATES = {
  waiting: t => `waits until ${when(t.due_at)}`,
  ready: t => `can be finished until ${when(t.expires_at)}`,
  refused: t => `refused; it can be asked for again from ${when(t.again_at)}`,
  withdrawn: t => `withdrawn; it can be asked for again from ${when(t.again_at)}`
};
const describe = t => `${t.name}: ${t.to} asks to take it from ${t.from}; ${STATES[t.state]?.(t) ?? t.state}`;

/** Ask for the site, or finish taking it. Prints the next proof to publish when one is needed. */
async function takeOver({ client }, auth, name, options) {
  const path = encodeURIComponent(name);
  const result = await client.request('POST', `${PATH}/${path}`, auth);
  const proof = result.outcome === 'unproven' ? await client.request('POST', `/api/v1/audiences/${path}/domain-proof`, auth) : null;
  if (options.json) out(JSON.stringify({ ...result, ...(proof ? { proof } : {}) }, null, 2));
  else if (proof) {
    out(`${name} does not prove yet that this account runs it (${result.reason}).`);
    for (const line of proofLines({ proof }, 'run this command again')) out(line);
  } else if (result.outcome === 'moved') out(`${name} now belongs to this account. Check its settings: the old webhook, address lists and server keys were removed.`);
  else out(`The owner of ${name} was told and may refuse. From ${when(result.takeover.due_at)}, run this command again to finish (until ${when(result.takeover.expires_at)}).`);
  return result.outcome === 'moved' ? 0 : NEEDS_ACTION;
}

export async function takeoverCommand(profile, domain, options) {
  if ((options.end && options.allow) || (!domain && (options.end || options.allow))) throw new UsageError('Usage: dba audiences takeover [DOMAIN] [--end | --allow [--wait SECONDS]]');
  const { client } = profile;
  if (!domain) {
    const { items } = await client.request('GET', PATH, await accountAuth(profile, 'audiences:read'));
    if (options.json) out(JSON.stringify({ items }, null, 2));
    else out(items.length ? items.map(describe).join('\n') : 'No requests to take over a site.');
    return 0;
  }
  const name = domain.toLowerCase();
  const auth = await accountAuth(profile, 'audiences:write');
  if (!options.end && !options.allow) return takeOver(profile, auth, name, options);
  const path = `${PATH}/${encodeURIComponent(name)}`;
  const result = options.end ? await client.request('DELETE', path, auth)
    : await changeOrAsk(profile, auth, options, { method: 'POST', path: `${path}/allow`, kind: 'audience_handover', params: { audience: name } });
  if (typeof result === 'number') return result;
  out(options.json ? JSON.stringify(result, null, 2) : describe(result.takeover));
  return 0;
}

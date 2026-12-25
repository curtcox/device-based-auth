/**
 * `dba audiences delegate [DOMAIN]`: let one other account act for a site you own, or answer when
 * your account was asked to. Exit status: 0 when done, or as `dba changes` while the owner decides.
 */
import { UsageError } from '../errors.js';
import { accountAuth, out } from './profile.js';
import { changeOrAsk } from './changes.js';

const PATH = '/api/v1/audience-delegates';
const USAGE = 'Usage: dba audiences delegate [DOMAIN --account ACCOUNT | DOMAIN --accept | DOMAIN --end] [--wait SECONDS]';
const when = ms => new Date(ms).toISOString();
const STATES = {
  asked: d => `asked; it can accept until ${when(d.expires_at)}`,
  waiting: d => `accepted; it may act from ${when(d.since)}`,
  active: d => `may act for it since ${when(d.since)}`
};
const describe = d => `${d.name}: ${d.owner} named ${d.account}; ${STATES[d.state]?.(d) ?? `${d.state}; an account can be named again from ${when(d.again_at)}`}`;

/** The one change asked for: how to make it here, and the change request when only the owner may. */
function changeFor(name, { account, accept, end }) {
  const path = `${PATH}/${encodeURIComponent(name)}`;
  if (end) return { method: 'DELETE', path };
  if (accept) return { method: 'POST', path: `${path}/accept`, kind: 'audience_delegate_accept', params: { audience: name } };
  return { method: 'POST', path, body: { account }, kind: 'audience_delegate', params: { audience: name, account } };
}

export async function delegateCommand(profile, domain, options) {
  const chosen = [options.account, options.accept, options.end].filter(Boolean).length;
  if (chosen !== (domain ? 1 : 0)) throw new UsageError(USAGE);
  if (!domain) {
    const { items } = await profile.client.request('GET', PATH, await accountAuth(profile, 'audiences:read'));
    if (options.json) out(JSON.stringify({ items }, null, 2));
    else out(items.length ? items.map(describe).join('\n') : 'No account was named to act for a site.');
    return 0;
  }
  const result = await changeOrAsk(profile, await accountAuth(profile, 'audiences:write'), options, changeFor(domain.toLowerCase(), options));
  if (typeof result === 'number') return result;
  out(options.json ? JSON.stringify(result, null, 2) : describe(result.delegate));
  return 0;
}

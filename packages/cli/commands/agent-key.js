/** `dba agent-key`: list, create, renew and revoke agent keys (dbag_…) for the gateway (task B17 VX9). */
import { UsageError } from '../errors.js';
import { relativeTime } from '../credentials.js';
import { agentKeyBody, agentKeyId, capOption, daysOption, formatAgentKeys, withRecentSignIn } from '../agent-keys.js';
import { out, note, usableDevice } from './profile.js';

/** API key from DBA_API_KEY (list and revoke only), else this device's credential. */
async function auth(profile, scope) {
  const apiKey = process.env.DBA_API_KEY?.trim();
  if (apiKey && scope) return { apiKey };
  try { return { device: await usableDevice(profile) }; } catch (error) {
    if (error instanceof UsageError && scope) throw new UsageError(`${error.message} Or set DBA_API_KEY to an API key with ${scope}.`);
    throw error;
  }
}

const onPending = req => {
  note(`Creating an agent key needs a recent sign-in: confirm it is you with one of your gates${req?.number ? ` (number ${req.number})` : ''}…`);
  if (req?.approve_url) note(`Approve with a code or security key at ${req.approve_url}`);
};

/** `dba agent-key list|create|renew|revoke`. */
export async function agentKeyCommand(profile, { options, positionals }) {
  const [sub = 'list', id] = positionals;
  const { client } = profile;
  if (sub === 'list') {
    const { items } = await client.request('GET', '/api/v1/agent-keys', await auth(profile, 'credentials:read'));
    if (options.json) { out(JSON.stringify({ items }, null, 2)); return; }
    for (const line of formatAgentKeys(items)) out(line);
    return;
  }
  if (sub === 'create') {
    const body = agentKeyBody({ name: options.name, actions: options.action || [], days: daysOption(options.days), cap: capOption(options.cap), websites: options.website || [], sharedWebsites: options['shared-websites'] === true });
    const { device } = await auth(profile, null);
    const created = await withRecentSignIn(client, device, () => client.request('POST', '/api/v1/agent-keys', { device, body }), { onPending });
    if (options.json) { out(JSON.stringify(created, null, 2)); return; }
    note(`Created agent key ${created.cid} "${created.name}" for ${created.sites.join(', ')}, until ${new Date(created.expires_at * 1000).toISOString()} (${relativeTime(created.expires_at)}); cost ${created.cost_microdollars} µ$.`);
    note(`Shown once. Give it to the agent as "Authorization: Bearer <key>" for the gateway ${created.gateway}.`);
    out(created.key);
    return;
  }
  if (sub === 'renew') {
    const cid = agentKeyId(id, 'Usage: dba agent-key renew crd_… [--days N] [--cap USD|none]');
    const cap = capOption(options.cap);
    const body = { ...(options.days !== undefined ? { days: daysOption(options.days) } : {}), ...(cap !== undefined ? { monthly_cap_microdollars: cap } : {}) };
    const renewed = await client.request('POST', `/api/v1/agent-keys/${cid}/renew`, { ...await auth(profile, null), body });
    if (options.json) { out(JSON.stringify(renewed, null, 2)); return; }
    out(`Renewed ${cid} until ${new Date(renewed.expires_at * 1000).toISOString()} (${relativeTime(renewed.expires_at)}); cost ${renewed.cost_microdollars} µ$.`);
    return;
  }
  if (sub === 'revoke') {
    const cid = agentKeyId(id, 'Usage: dba agent-key revoke crd_…');
    await client.request('DELETE', `/api/v1/credentials/${cid}`, await auth(profile, 'credentials:revoke'));
    out(`Revoked ${cid}: the key and every token it was exchanged for stop working.`);
    return;
  }
  throw new UsageError(`Unknown agent-key command "${sub}" (list, create, renew, revoke)`);
}

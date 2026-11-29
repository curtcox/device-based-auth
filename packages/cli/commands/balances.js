import { out, usableDevice } from './profile.js';

/** `dba balances`: the account's joined view, authorized with joined:read. */
export async function balances(profile, { options }) {
  const apiKey = process.env.DBA_API_KEY?.trim();
  const auth = apiKey ? { apiKey } : { device: await usableDevice(profile) };
  const result = await profile.client.request('GET', `/api/v1/joined${options.fresh ? '?fresh=1' : ''}`, auth);
  if (options.json) { out(JSON.stringify(result, null, 2)); return; }
  out(`Joined balances (${result.state}) — total ${(result.total_balance_microdollars / 1000000).toFixed(6)} USD`);
  for (const site of result.sites) out(`${site.site.padEnd(22)} ${site.joined ? `${(site.balance_microdollars / 1000000).toFixed(6)} USD${site.stale ? ' (stale)' : ''}` : site.reason}`);
  for (const error of result.errors) out(`${error.site}: ${error.code}`);
}

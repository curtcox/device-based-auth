/**
 * `dba agent-key` (task B17 VX9): agent keys (dbag_…) from the command line, the same calls the
 * dashboard's Agent keys panel makes. Creating one needs a recent sign-in; a dashboard device gets
 * that from its own gates (POST /api/v1/session/reverify), which `reverifyDevice` waits for.
 */
import { UsageError, ApiError } from './errors.js';
import { pause } from './pause.js';
import { cleanText, day } from './text.js';

const CID = /^crd_[0-9A-Za-z]{8,32}$/;
const MAX_DAYS = 90;

/** A whole number of days from 1 to 90, or undefined when not given. */
export function daysOption(value) {
  if (value === undefined) return undefined;
  const days = Number(value);
  if (!Number.isSafeInteger(days) || days < 1 || days > MAX_DAYS) throw new UsageError(`--days must be a whole number from 1 to ${MAX_DAYS}`);
  return days;
}

/**
 * The monthly cap in µ$ from --cap (US dollars, e.g. 5 or 2.50) or "none" (no cap: null);
 * undefined when not given.
 */
export function capOption(value) {
  if (value === undefined) return undefined;
  if (String(value).toLowerCase() === 'none') return null;
  if (!/^\d+(\.\d{1,6})?$/.test(String(value))) throw new UsageError('--cap must be an amount in US dollars (e.g. 5 or 2.50), or none');
  const micro = Math.round(Number(value) * 1_000_000);
  if (micro < 1 || micro > 1_000_000_000) throw new UsageError('--cap must be more than 0 and at most 1000 US dollars');
  return micro;
}

const REGISTER_APPS = 'hashbin:apps:register';

/** One --website: https and a host, without the final slash people paste. */
function websiteOption(text) {
  let url;
  try { url = new URL(text); } catch { throw new UsageError(`"${cleanText(text)}" is not a web address such as https://you.example`); }
  if (url.protocol !== 'https:' || url.origin !== text.replace(/\/$/, '')) throw new UsageError(`--website takes https and the host only, e.g. https://you.example (not "${cleanText(text)}")`);
  return url.origin;
}

/** The body of POST /api/v1/agent-keys from the command's options. */
export function agentKeyBody({ name, actions = [], days, cap, websites = [], sharedWebsites = false }) {
  if (!name || !String(name).trim()) throw new UsageError('--name is required (shown on the dashboard and in alerts)');
  const list = actions.flatMap(a => String(a).split(/[\s,]+/)).filter(Boolean);
  if (!list.length) throw new UsageError('Give at least one --action, e.g. --action hashbin:content:write');
  for (const a of list) if (!/^[a-z0-9-]+:[a-z0-9_:.*-]+$/i.test(a)) throw new UsageError(`"${a}" is not a site action (e.g. hashbin:content:write)`);
  const named = websites.flatMap(w => String(w).split(/[\s,]+/)).filter(Boolean).map(websiteOption);
  if (list.includes(REGISTER_APPS) !== named.length > 0) throw new UsageError(`${REGISTER_APPS} and --website go together: name each website its apps may use, e.g. --website https://you.example`);
  if (sharedWebsites && !named.length) throw new UsageError('--shared-websites goes with --website');
  return { name: String(name).trim(), actions: [...new Set(list)], ...(named.length ? { app_websites: [...new Set(named)], app_websites_shared: sharedWebsites } : {}), ...(days !== undefined ? { days } : {}), ...(cap !== undefined ? { monthly_cap_microdollars: cap } : {}) };
}

/** Checks an agent key id given on the command line. */
export function agentKeyId(cid, usage) {
  if (!cid) throw new UsageError(usage);
  if (!CID.test(cid)) throw new UsageError(`"${cleanText(cid)}" is not an agent key id (crd_…)`);
  return cid;
}

const usd = micro => `$${(micro / 1_000_000).toFixed(micro % 10_000 ? 6 : 2).replace(/(\.\d\d\d*?)0+$/, '$1')}`;

/** One line per agent key: id, state, name, sites, expiry and month spend against its cap. */
export function formatAgentKeys(items, now = Date.now()) {
  if (!items.length) return ['No agent keys. Make one with: dba agent-key create --name NAME --action SITE:ACTION'];
  return items.map(k => {
    const state = k.revoked_at ? 'revoked' : k.expires_at * 1000 <= now ? 'expired' : 'live';
    const spend = `${usd(k.spent_this_month_microdollars ?? 0)}${k.cap_microdollars == null ? '' : ` of ${usd(k.cap_microdollars)}`} this month`;
    return `${cleanText(k.cid)}  ${state.padEnd(7)}  ${cleanText(k.name)}  ${(k.sites || []).map(cleanText).join(', ')}  until ${day(k.expires_at)}  ${spend}${k.app_websites ? `  apps on ${k.app_websites.map(cleanText).join(', ')}` : ''}`;
  });
}

/**
 * Ask this dashboard device's gates to stand in for a recent sign-in and wait for them. Returns
 * when reverified; throws when denied or the wait ends.
 */
export async function reverifyDevice(client, device, { waitSeconds = 300, onPending = () => {}, sleep = pause, clock = () => Date.now() } = {}) {
  const deadline = clock() + waitSeconds * 1000;
  let told = false;
  for (;;) {
    const result = await client.request('POST', '/api/v1/session/reverify', { device, body: {} });
    if (result.status === 'reverified') return result;
    if (result.status !== 'pending') throw new ApiError('Your gates refused to confirm it is you.', result.code || 'gate_denied');
    if (!told) { told = true; onPending(result.gate_request); }
    const wait = Math.max(1, Number(result.gate_request?.retry_after) || 2) * 1000;
    if (clock() + wait > deadline) throw new ApiError('Gave up waiting for your gates to confirm it is you.', 'reverify_timeout');
    await sleep(wait);
  }
}

/**
 * Run `call`; when it is refused for want of a recent sign-in and `device` is a dashboard device,
 * re-verify through the gates once and run it again.
 */
export async function withRecentSignIn(client, device, call, options = {}) {
  try { return await call(); } catch (error) {
    if (!(error instanceof ApiError) || error.code !== 'reverification_required' || !device) throw error;
  }
  await reverifyDevice(client, device, options);
  return call();
}

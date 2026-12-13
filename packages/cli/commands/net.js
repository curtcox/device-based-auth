/** `dba net test`: what devicebasedauth.org sees of this device's network (task B10 N9). */
import { UsageError } from '../errors.js';
import { out, usableDevice } from './profile.js';

/** Lines for a net-test answer: the address and round trip, then each grant with net rules. */
export function formatNetTest(result) {
  const lines = [`Address seen: ${result.address ?? 'unknown'}; round trip ${result.rtt_ms} ms (best of ${result.samples}, signing included).`];
  const ruled = result.grants.filter(g => g.net);
  for (const g of ruled) lines.push(`${g.ok ? 'passes' : 'fails '}  grant ${g.index} (${g.actions.join(', ')})${g.ok ? '' : `: ${g.reasons.join(', ')}`}`);
  if (!ruled.length) lines.push('No grant of this credential has net.client rules.');
  return lines;
}

/** `dba net test [--samples N] [--json]`. */
export async function netCommand(profile, { options, positionals }) {
  if (positionals[0] !== 'test') throw new UsageError('Usage: dba net test [--samples 1-5] [--json]');
  const samples = options.samples === undefined ? 1 : Number(options.samples);
  if (!Number.isSafeInteger(samples) || samples < 1 || samples > 5) throw new UsageError('--samples must be 1–5');
  const result = await profile.client.request('GET', `/api/v1/net-test?samples=${samples}`, { device: await usableDevice(profile) });
  if (options.json) { out(JSON.stringify(result, null, 2)); return; }
  for (const line of formatNetTest(result)) out(line);
}

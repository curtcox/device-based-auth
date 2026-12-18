/**
 * `dba location sample` and `dba location report` (^location-reliability): record what a verifier
 * sees of this device, labelled with where it really is, and measure how often each place,
 * network or timing check passes when it should and when it should not.
 */
import { appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { inspectCredential, reliabilityReport, reliabilityCheckErrors, grantAddressLists, grantNamedLists, grantDnsNames, createAddressListResolver, createAreaListResolver, createHoursListResolver, createDohResolver } from '@devicebasedauth/verify';
import { UsageError } from '../errors.js';
import { out, ensureDir, readTextFile, usableDevice } from './profile.js';

const USAGE = 'dba location sample (--inside AREA[,AREA] | --away) [--tag vpn,relay] [--device-at LAT,LON,ACC_M] [--samples 1-5] [--file F] | dba location report --checks FILE [--file F] [--json]';
const NAME = /^[A-Za-z0-9_.-]{1,64}$/;

/** The default samples file, beside the profile's credential. */
export const samplesFile = profile => join(profile.paths.dir, 'location-samples.jsonl');

const names = (text, what) => {
  const list = String(text).split(',').map(s => s.trim()).filter(Boolean);
  if (!list.length || list.some(n => !NAME.test(n))) throw new UsageError(`${what} must be names of letters, digits, ".", "_" or "-"`);
  return [...new Set(list)];
};

/** A device reading from `--device-at LAT,LON,ACC_M`. */
export function deviceReading(text) {
  const parts = String(text).split(',').map(s => Number(s.trim()));
  const [lat, lon, acc_m] = parts;
  if (parts.length !== 3 || !(lat >= -90 && lat <= 90) || !(lon >= -180 && lon <= 180) || !(acc_m >= 0)) throw new UsageError('--device-at must be LAT,LON,ACCURACY_M');
  return { lat, lon, acc_m };
}

/** One labelled sample from a net-test answer and the options (pure, for tests). */
export function buildSample(result, options, { at, device }) {
  if ((options.inside === undefined) === !options.away) throw new UsageError('Say where this device really is: --inside AREA[,AREA] or --away');
  const network = { ...(result.network || {}), ...(result.address ? { ip: result.address } : {}), rtt_ms: result.rtt_ms };
  return {
    at, device, inside: options.away ? [] : names(options.inside, '--inside'),
    ...(options.tag !== undefined ? { tags: names(options.tag, '--tag') } : {}),
    location: { network, ...(options['device-at'] !== undefined ? { device: deviceReading(options['device-at']) } : {}) }
  };
}

/** Parse a samples file (JSON lines; blank and unreadable lines skipped). */
export function parseSamples(text) {
  return String(text || '').split('\n').map(line => line.trim()).filter(Boolean).flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });
}

const percent = r => r === null ? '   –' : `${Math.round(r * 100)}%`.padStart(4);

/** Lines for a report: one per check, then the tags where it behaved differently. */
export function formatReport(report) {
  if (!report.samples) return ['No samples yet. Take some: dba location sample --inside office (and --away elsewhere).'];
  const lines = [`${report.samples} sample${report.samples === 1 ? '' : 's'}. Pass rate: passes when inside; false passes: passes when not.`];
  for (const c of report.checks) {
    lines.push(`${c.name} (${c.area}): pass rate ${percent(c.pass_rate)} of ${c.should_pass}, false passes ${percent(c.false_pass_rate)} of ${c.should_fail}`);
    for (const [tag, t] of Object.entries(c.by_tag)) if (tag !== 'untagged') lines.push(`    ${tag}: pass rate ${percent(t.pass_rate)} of ${t.should_pass}, false passes ${percent(t.false_pass_rate)} of ${t.should_fail}`);
    const misses = Object.entries(c.missed_because).sort(([, a], [, b]) => b - a).map(([r, n]) => `${r} ×${n}`);
    if (misses.length) lines.push(`    missed because: ${misses.join(', ')}`);
  }
  return lines;
}

/** The named lists and DNS names the checks use, fetched now (they may have changed since the samples). */
async function resolveFor(checks, origin) {
  const grants = checks.map(c => ({ actions: ['dba-check:run'], ...c.grant }));
  const issuer = origin;
  const lists = async (make, refs) => refs.length ? make({ issuer }).resolveAll(refs) : null;
  const dnsNames = grantDnsNames(grants);
  const [address_lists, area_lists, hours_lists, dns] = await Promise.all([lists(createAddressListResolver, grantAddressLists(grants)),
    lists(createAreaListResolver, grantNamedLists(grants, 'area')), lists(createHoursListResolver, grantNamedLists(grants, 'hours')),
    dnsNames.length ? createDohResolver().resolveAll(dnsNames) : null]);
  return Object.fromEntries(Object.entries({ address_lists, area_lists, hours_lists, dns }).filter(([, v]) => v));
}

/** `dba location sample|report`. */
export async function locationCommand(profile, { options, positionals }) {
  const file = options.file ?? samplesFile(profile);
  if (positionals[0] === 'sample') {
    const samples = options.samples === undefined ? 1 : Number(options.samples);
    if (!Number.isSafeInteger(samples) || samples < 1 || samples > 5) throw new UsageError('--samples must be 1–5');
    buildSample({ rtt_ms: 0 }, options, { at: 0 }); // refuse bad labels before the paid request
    const device = await usableDevice(profile);
    const result = await profile.client.request('GET', `/api/v1/net-test?samples=${samples}`, { device });
    const sample = buildSample(result, options, { at: Math.floor(Date.now() / 1000), device: inspectCredential(device.credential).payload.sub });
    if (options.file === undefined) await ensureDir(profile.paths.dir);
    await appendFile(file, `${JSON.stringify(sample)}\n`, { mode: 0o600 });
    out(`Recorded a sample (${sample.inside.length ? `inside ${sample.inside.join(', ')}` : 'away'}${sample.tags ? `, ${sample.tags.join(', ')}` : ''}): address ${result.address ?? 'unknown'}, network place ${result.network?.lat !== undefined ? `${result.network.lat},${result.network.lon}` : 'unknown'}, round trip ${result.rtt_ms} ms. Saved to ${file}.`);
    return;
  }
  if (positionals[0] === 'report') {
    if (!options.checks) throw new UsageError(`Usage: ${USAGE}`);
    let checks;
    try { checks = JSON.parse(await readTextFile(options.checks) ?? 'null'); } catch { checks = null; }
    if (!checks) throw new UsageError(`Cannot read checks from ${options.checks} (a JSON list of { name, area, grant })`);
    const errors = reliabilityCheckErrors(checks);
    if (errors.length) throw new UsageError(errors.slice(0, 5).join('; '));
    const report = reliabilityReport(parseSamples(await readTextFile(file)), checks, { resolved: await resolveFor(checks, profile.origin) });
    if (options.json) { out(JSON.stringify(report, null, 2)); return; }
    for (const line of formatReport(report)) out(line);
    return;
  }
  throw new UsageError(`Usage: ${USAGE}`);
}

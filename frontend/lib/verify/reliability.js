// Generated from packages/verify/src/reliability.js by scripts/sync-browser-lib.mjs. Do not edit.
/**
 * Location reliability (^location-reliability): how often a place, network or timing check passes
 * when it should and when it should not, measured from labelled samples instead of assumed.
 *
 * A sample is what a verifier would have seen at one moment, plus the truth the owner recorded:
 *   { at: seconds, device?: id, inside: ['office', …] (the areas it really was in),
 *     tags?: ['vpn', 'relay', …] (deliberate tests), location: { network?: { ip, country, region,
 *     lat, lon, rtt_ms }, device?: { lat, lon, acc_m, t? } } }
 * A check is a grant's evidence rules for one named area:
 *   { name, area, grant: { where?, net?, when? } }
 * It should pass on samples whose `inside` lists its area, and fail on the others. Named lists and
 * DNS names the checks use come in `resolved` ({ address_lists, area_lists, hours_lists, dns },
 * as the verifier's resolvers return them); without them they count as unavailable.
 */
import { evaluateGrants, validateGrants } from './grants.js';

const ACTION = 'dba-check:run';
const CHECK_KEYS = new Set(['where', 'net', 'when']);
const rate = (k, n) => n ? Math.round((k / n) * 1000) / 1000 : null;

/** Problems with a check list (empty when it can be used). */
export function reliabilityCheckErrors(checks) {
  if (!Array.isArray(checks) || checks.length === 0 || checks.length > 64) return ['checks must be a list of 1–64 checks'];
  const errors = [];
  const names = new Set();
  checks.forEach((c, i) => {
    if (!c || typeof c !== 'object' || typeof c.name !== 'string' || !c.name || typeof c.area !== 'string' || !c.area) { errors.push(`checks[${i}] needs a name and an area`); return; }
    if (names.has(c.name)) errors.push(`checks[${i}].name ${c.name} is used twice`);
    names.add(c.name);
    const keys = Object.keys(c.grant || {});
    if (!keys.length || keys.some(k => !CHECK_KEYS.has(k))) { errors.push(`checks[${i}].grant must hold where, net or when only`); return; }
    for (const e of validateGrants([{ actions: [ACTION], ...c.grant }])) errors.push(`checks[${i}]: ${e.replace(/^grants\[0\]\.?/, '')}`);
  });
  return errors;
}

/** Does one check pass on one sample? { pass, reasons } */
export function runCheck(check, sample, resolved = {}) {
  // A recorded device reading is from the sample's moment unless it says otherwise (its `t`).
  const location = { ...sample.location };
  if (location.device && !Number.isFinite(location.device.t)) location.device = { ...location.device, t: sample.at };
  const context = { action: ACTION, now: sample.at, location, online: true, ...resolved };
  const result = evaluateGrants([{ actions: [ACTION], ...check.grant }], context);
  return { pass: result.allow, reasons: result.allow ? [] : result.reasons[0] };
}

function tally() { return { should_pass: 0, passed: 0, should_fail: 0, false_passes: 0 }; }
function count(t, should, pass) {
  if (should) { t.should_pass++; if (pass) t.passed++; } else { t.should_fail++; if (pass) t.false_passes++; }
}
const finish = t => ({ ...t, pass_rate: rate(t.passed, t.should_pass), false_pass_rate: rate(t.false_passes, t.should_fail) });

/**
 * The report: per check, its pass rate (passed / should pass) and false-pass rate (passed /
 * should fail), overall and by tag, device and month, with the reasons it failed when it should
 * have passed. Rates are null when there were no samples of that kind.
 */
export function reliabilityReport(samples, checks, { resolved = {} } = {}) {
  const errors = reliabilityCheckErrors(checks);
  if (errors.length) throw new TypeError(errors.join('; '));
  const usable = (Array.isArray(samples) ? samples : []).filter(s => s && Number.isFinite(s.at) && Array.isArray(s.inside));
  return {
    samples: usable.length,
    checks: checks.map(check => {
      const all = tally(); const byTag = {}; const byDevice = {}; const byMonth = {}; const misses = {};
      for (const sample of usable) {
        const should = sample.inside.includes(check.area);
        const { pass, reasons } = runCheck(check, sample, resolved);
        count(all, should, pass);
        for (const tag of sample.tags?.length ? sample.tags : ['untagged']) count(byTag[tag] ||= tally(), should, pass);
        count(byDevice[sample.device ?? 'unknown'] ||= tally(), should, pass);
        count(byMonth[new Date(sample.at * 1000).toISOString().slice(0, 7)] ||= tally(), should, pass);
        if (should && !pass) for (const r of reasons) misses[r] = (misses[r] || 0) + 1;
      }
      const each = group => Object.fromEntries(Object.entries(group).sort(([a], [b]) => a.localeCompare(b)).map(([k, t]) => [k, finish(t)]));
      return { name: check.name, area: check.area, ...finish(all), by_tag: each(byTag), by_device: each(byDevice), by_month: each(byMonth), missed_because: misses };
    })
  };
}

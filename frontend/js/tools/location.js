/**
 * Location reliability on a phone (^location-reliability-web): the browser side of
 * `dba location sample|report`. A sample is what GET /api/v1/net-test saw of this browser's
 * device credential (address, network place, round trip) and the phone's own reading
 * (navigator.geolocation), labelled with where the owner says it really is. Samples stay in this
 * browser's localStorage, in the same shape as the CLI's location-samples.jsonl, so the two can
 * be swapped. The report is reliabilityReport from @devicebasedauth/verify, run here.
 *
 * Samples and checks may come from imported files, so everything is rendered as text through h().
 */
import { h, $, replace, notice, table, dl, pretty } from '../html.js';
import { getConfig, dashboardDevice, enrollDashboardDevice } from '../auth.js';
import { explainReason } from './common.js';
import { withHelp } from '../help.js';
import { locationSample, parseSamples, samplesText, reliabilityReport, reliabilityCheckErrors, suggestChecks, SAMPLE_NAME, grantAddressLists, grantNamedLists, createAddressListResolver, createAreaListResolver, createHoursListResolver, sealTo } from '/lib/verify/index.js';
import { errorNotice } from '../errors.js';

const SAMPLES_KEY = 'dba-location-samples';
const CHECKS_KEY = 'dba-location-checks';
const LABELS_KEY = 'dba-location-labels';
const MAX_SAMPLES = 10000;
/** The most sealed bytes one handoff carries (LOCATION_HANDOFF_LIMITS.bytes). */
const MAX_SEALED = 1024 * 1024;
const form = $('#sample-form');
const checksBox = $('#checks');
let device = null;

function store() { try { return window.localStorage; } catch { return null; } }
function load(key, fallback) { try { return JSON.parse(store()?.getItem(key) ?? 'null') ?? fallback; } catch { return fallback; } }
function keep(key, value) { try { store()?.setItem(key, JSON.stringify(value)); return true; } catch { return false; } }

const usable = s => s && typeof s === 'object' && Number.isFinite(s.at) && Array.isArray(s.inside);
/** The stored samples, oldest first. */
const samples = () => load(SAMPLES_KEY, []).filter(usable);
function saveSamples(list) {
  const sorted = list.filter(usable).sort((a, b) => a.at - b.at).slice(-MAX_SAMPLES);
  if (!keep(SAMPLES_KEY, sorted)) throw new Error('This browser would not store the samples (private browsing, or storage is full). Download them first.');
  renderSamples();
}

const names = text => String(text || '').split(',').map(s => s.trim()).filter(Boolean);
const when = at => new Date(at * 1000).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });
const percent = r => r === null ? '–' : `${Math.round(r * 100)}%`;
const coords = p => p && Number.isFinite(p.lat) && Number.isFinite(p.lon) ? `${p.lat.toFixed(4)}, ${p.lon.toFixed(4)}` : '—';

/** The phone's own reading, as a sample records it: { lat, lon, acc_m, t }. */
function reading() {
  if (!navigator.geolocation) return Promise.reject(new Error('This browser cannot read its location.'));
  return new Promise((resolve, reject) => navigator.geolocation.getCurrentPosition(
    p => resolve({ lat: p.coords.latitude, lon: p.coords.longitude, acc_m: Math.round(p.coords.accuracy), t: Math.floor(p.timestamp / 1000) }),
    e => reject(new Error(e.code === 1 ? 'Location permission was refused. Allow it for this site, or untick "Include this phone\'s own location".' : `The phone could not read its location (${e.message || 'timed out'}).`)),
    { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 }));
}

/** This browser's device credential (the dashboard's), or null. */
async function findDevice() {
  try { const dba = await dashboardDevice(); return await dba.ready() ? dba : null; } catch { return null; }
}

function renderDevice() {
  const status = $('#device-status');
  form.elements.net.checked = !!device;
  if (device) {
    const p = device.payload;
    replace(status, dl([['Device', `${p.device?.name || 'This browser'} (${p.sub})`], ['Credential', p.cid], ['Expires', new Date(p.exp * 1000).toLocaleString()]]),
      h('p', { class: 'hint' }, 'Each sample that includes what devicebasedauth.org sees is one net test from this browser\'s dashboard device, which is free.'));
    return;
  }
  const use = h('button', { type: 'button', class: 'secondary', id: 'use-device' }, 'Use this browser as a device');
  const useHelp = 'Opens a window where you approve this browser as a device of your account. Approving issues it a dashboard credential, charged the price of issuing a credential, and signs the dashboard in on this browser; revoke the device in the dashboard when you are done.';
  use.addEventListener('click', async () => {
    use.disabled = true;
    const ua = navigator.userAgent;
    const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Browser';
    status.append(notice('info', 'Approve this browser in the window that just opened.'));
    try { device = await enrollDashboardDevice(`Dashboard — ${browser}`); renderDevice(); } catch (error) {
      use.disabled = false;
      status.append(error.code === 'popup_blocked' ? notice('error', 'The approval window was blocked. Allow pop-ups for this site and try again.') : errorNotice(error));
    }
  });
  replace(status, notice('warn', 'This browser has no device credential, so samples can hold only the phone\'s own location: network place, address and round-trip checks will count them as unavailable.'),
    h('p', {}, 'Make this browser a device of your account (it also signs the dashboard in here; revoke it there when you are done):'), withHelp(use, useHelp));
}

/** Take one sample from the form. Returns it (already stored). */
async function takeSample() {
  const away = form.elements.where.value === 'away';
  const inside = away ? [] : names(form.elements.areas.value);
  const tags = names(form.elements.tags.value);
  if (!away && !inside.length) throw new Error('Name the areas you are in, or choose "Away from all of them".');
  const bad = [...inside, ...tags].find(n => !SAMPLE_NAME.test(n));
  if (bad) throw new Error(`"${bad}" is not a name: use letters, digits, ".", "_" or "-" (up to 64).`);
  const wantNet = form.elements.net.checked; const wantReading = form.elements.reading.checked;
  if (!wantNet && !wantReading) throw new Error('Include this phone\'s location, what devicebasedauth.org sees, or both.');
  if (wantNet && !device) throw new Error('What devicebasedauth.org sees needs this browser\'s device credential (above). Untick it to record only the phone\'s location.');
  keep(LABELS_KEY, { areas: form.elements.areas.value, tags: form.elements.tags.value });
  const at = Math.floor(Date.now() / 1000);
  const [net, phone] = await Promise.all([
    wantNet ? device.api(`/api/v1/net-test?samples=${Number(form.elements.samples.value)}`, { auth: true }) : null,
    wantReading ? reading() : null
  ]);
  const sample = locationSample({ at, ...(device ? { device: device.payload.sub } : {}), inside, ...(tags.length ? { tags } : {}), net, reading: phone });
  saveSamples([...samples(), sample]);
  return sample;
}

function describeSample(s) {
  const net = s.location?.network; const phone = s.location?.device;
  return [
    s.inside.length ? `inside ${s.inside.join(', ')}` : 'away',
    s.tags?.length ? s.tags.join(', ') : '',
    net?.ip ?? '—',
    net ? `${coords(net)}${net.country ? ` (${[net.country, net.region].filter(Boolean).join(' ')})` : ''}` : '—',
    phone ? `${coords(phone)} ±${phone.acc_m} m` : '—',
    Number.isFinite(net?.rtt_ms) ? `${net.rtt_ms} ms` : '—'
  ];
}

function renderSamples() {
  const list = samples();
  const out = $('#samples-list');
  if (!list.length) { replace(out, h('p', { class: 'muted', id: 'samples-count' }, 'No samples yet.')); return; }
  const recent = list.slice(-20).reverse();
  replace(out, h('p', { id: 'samples-count' }, `${list.length} sample${list.length === 1 ? '' : 's'} in this browser${list.length > recent.length ? ` (the latest ${recent.length} below)` : ''}.`),
    h('ul', { class: 'stack', id: 'samples-table' }, recent.map(s => {
      const remove = h('button', { type: 'button', class: 'secondary small', 'aria-label': `Delete the sample from ${when(s.at)}`, 'aria-describedby': 'sample-delete-help' }, 'Delete');
      remove.addEventListener('click', () => { const all = samples(); const i = all.findIndex(x => JSON.stringify(x) === JSON.stringify(s)); if (i >= 0) { all.splice(i, 1); saveSamples(all); } });
      const [where, tags, address, place, phone, rtt] = describeSample(s);
      return h('li', {}, h('strong', {}, `${when(s.at)}: ${where}`), tags ? ` (${tags})` : '', ' ', remove,
        h('div', { class: 'small muted' }, `Network: ${address === '—' && place === '—' ? '—' : `${address}, ${place}, ${rtt}`}`),
        h('div', { class: 'small muted' }, `Phone: ${phone}`));
    })));
}

/** Named lists the checks use, fetched now (as the CLI does). Host names stay unresolved: the page may only reach this origin. */
async function resolveFor(checks) {
  const grants = checks.map(c => ({ actions: ['dba-check:run'], ...c.grant }));
  const issuer = location.origin;
  const lists = async (make, refs) => refs.length ? make({ issuer }).resolveAll(refs) : null;
  const [address_lists, area_lists, hours_lists] = await Promise.all([lists(createAddressListResolver, grantAddressLists(grants)),
    lists(createAreaListResolver, grantNamedLists(grants, 'area')), lists(createHoursListResolver, grantNamedLists(grants, 'hours'))]);
  return Object.fromEntries(Object.entries({ address_lists, area_lists, hours_lists }).filter(([, v]) => v));
}

const rates = t => `${percent(t.pass_rate)} of ${t.should_pass}`;
const falses = t => `${percent(t.false_pass_rate)} of ${t.should_fail}`;
const breakdown = (title, group) => Object.keys(group).length > 1 || title === 'Tag'
  ? table([title, 'Pass rate', 'False passes'], Object.entries(group).map(([k, t]) => [k, rates(t), falses(t)])) : null;

function renderReport(report) {
  const out = $('#report');
  if (!report.samples) { replace(out, notice('info', 'No samples yet: take some inside each area, and some away.')); return; }
  replace(out, h('p', {}, `${report.samples} sample${report.samples === 1 ? '' : 's'}. Pass rate: how often a check passed when you were inside its area. False passes: how often it passed when you were not.`),
    report.checks.map(c => h('div', { class: 'card stack report-check' },
      h('h3', {}, c.name.includes(`(${c.area})`) ? c.name : `${c.name} (${c.area})`),
      dl([['Pass rate', rates(c)], ['False passes', falses(c)]]),
      breakdown('Tag', c.by_tag), breakdown('Device', c.by_device), breakdown('Month', c.by_month),
      Object.keys(c.missed_because).length ? h('div', {}, h('p', {}, 'Missed because:'), h('ul', {}, Object.entries(c.missed_because).sort(([, a], [, b]) => b - a)
        .map(([reason, n]) => h('li', {}, h('code', {}, reason), ` ×${n} — ${explainReason(reason)}`)))) : null)));
}

async function runReport() {
  const out = $('#report');
  let checks;
  try { checks = JSON.parse(checksBox.value); } catch { replace(out, notice('error', 'The checks are not JSON: a list of { name, area, grant }.')); return; }
  const errors = reliabilityCheckErrors(checks);
  if (errors.length) { replace(out, notice('error', h('ul', {}, errors.slice(0, 8).map(e => h('li', {}, e))))); return; }
  keep(CHECKS_KEY, checksBox.value);
  replace(out, h('p', { class: 'muted' }, 'Fetching named lists…'));
  try { renderReport(reliabilityReport(samples(), checks, { resolved: await resolveFor(checks) })); } catch (error) { replace(out, notice('error', error.message)); }
}

function download() {
  const link = h('a', { href: URL.createObjectURL(new Blob([samplesText(samples())], { type: 'application/x-ndjson' })), download: 'location-samples.jsonl' });
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 10000);
}

async function importFile(file) {
  const before = samples();
  const seen = new Set(before.map(s => JSON.stringify(s)));
  const added = parseSamples(await file.text()).filter(s => usable(s) && !seen.has(JSON.stringify(s)));
  saveSamples([...before, ...added]);
  $('#samples-list').prepend(notice('success', `Added ${added.length} sample${added.length === 1 ? '' : 's'} from ${file.name}.`));
}

/**
 * The CLI's request in this page's fragment (`#receive=TOKEN~X~Y`, from dba location receive): the
 * slot's upload token and the public key to seal to. A fragment is never sent to any server.
 */
function handoffRequest() {
  const match = /^#receive=(lhot_[A-Za-z0-9_.-]+)~([A-Za-z0-9_-]{43})~([A-Za-z0-9_-]{43})$/.exec(location.hash);
  return match ? { token: match[1], jwk: { kty: 'EC', crv: 'P-256', x: match[2], y: match[3] } } : null;
}

/** Seal every sample to the CLI's key and send them once; the link is spent either way it ends. */
async function sendSamples({ token, jwk }) {
  const list = samples();
  if (!list.length) throw new Error('This browser has no samples yet: take some below, then send them.');
  const sealed = await sealTo(jwk, samplesText(list));
  if (sealed.length > MAX_SEALED) throw new Error(`${list.length} samples are too many to send at once: download them below and move the file instead.`);
  const response = await fetch('/api/v1/location-handoffs/upload', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token, sealed }) });
  const answer = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(answer.error || `Sending failed (${response.status})`), { code: answer.code, status: response.status });
  history.replaceState(null, '', location.pathname);
  return list.length;
}

function initHandoff() {
  const request = handoffRequest();
  if (!request) return;
  $('#handoff-panel').hidden = false;
  const button = $('#send-samples');
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const sent = await sendSamples(request);
      replace($('#handoff-result'), notice('success', `Sent ${sent} sample${sent === 1 ? '' : 's'}. The CLI adds them to its file now; they stay here too.`));
    } catch (error) {
      button.disabled = ['handoff_used', 'handoff_expired'].includes(error.code);
      replace($('#handoff-result'), errorNotice(error));
    }
  });
}

async function init() {
  initHandoff();
  const labels = load(LABELS_KEY, {});
  form.elements.areas.value = labels.areas || '';
  form.elements.tags.value = labels.tags || '';
  checksBox.value = load(CHECKS_KEY, '') || '';
  renderSamples();
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const out = $('#sample-result'); const button = $('#take-sample');
    button.disabled = true; replace(out, h('p', { class: 'muted' }, 'Taking a sample…'));
    try {
      const s = await takeSample();
      const [where, , address, place, phone, rtt] = describeSample(s);
      replace(out, notice('success', `Recorded (${where}): address ${address}, network place ${place}, phone ${phone}, round trip ${rtt}.`));
    } catch (error) {
      replace(out, error.code === 'insufficient_balance' || error.status === 402 ? notice('error', 'Your balance is too low for a net test. Add credit in the dashboard.') : errorNotice(error));
    } finally { button.disabled = false; }
  });
  $('#download-samples').addEventListener('click', download);
  $('#import-samples').addEventListener('change', event => { const file = event.target.files?.[0]; if (file) importFile(file).catch(error => $('#samples-list').prepend(notice('error', error.message))); event.target.value = ''; });
  $('#clear-samples').addEventListener('click', () => { if (window.confirm('Delete every sample stored in this browser? Download them first to keep them.')) saveSamples([]); });
  $('#suggest-checks').addEventListener('click', () => {
    const suggested = suggestChecks(samples());
    if (!suggested.length) { replace($('#report'), notice('info', 'Take some samples inside an area first.')); return; }
    checksBox.value = pretty(suggested);
    replace($('#report'), notice('info', 'Suggested checks are fitted to the samples taken inside each area, so they pass there by construction: watch their false passes, and their pass rates on later samples.'));
  });
  $('#run-report').addEventListener('click', runReport);
  await getConfig().catch(() => null);
  device = await findDevice();
  renderDevice();
}

init();

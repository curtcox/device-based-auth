/**
 * Grant builder: a form → one grant (spec/evaluation.md vocabulary v1), validated and described
 * live with the verify library, plus copyable JSON, `dba enroll` and browser SDK snippets.
 * Audience catalogs come from the public audience registry and are rendered as text only.
 */
import { api } from '../api.js';
import { getConfig } from '../auth.js';
import { h, $, replace, notice, copyButton, pretty } from '../html.js';
import { validateGrant, describeGrant, DAYS, generateKeyPair, signJws } from '/lib/verify/index.js';
import { timeZones, localZone, zonedToEpoch, listOrUndefined, numberOrUndefined, shellQuote } from './common.js';
import { isPreciseArea, coarsenArea, PRECISE_AREA_WARNING } from '../places.js';
import { withHelp, buttonHelp, describe, hint } from '../help.js';

const form = $('#builder-form');
const catalogBox = $('#catalog');
let audiences = [];
const catalogs = new Map();
const DAY_LABELS = { sun: 'Sun', mon: 'Mon', tue: 'Tue', wed: 'Wed', thu: 'Thu', fri: 'Fri', sat: 'Sat' };

function windowRow({ days = ['mon', 'tue', 'wed', 'thu', 'fri'], from = '09:00', to = '17:00' } = {}) {
  const row = h('div', { class: 'window-row' },
    h('div', { class: 'days' }, DAYS.map(d => h('label', {}, h('input', { type: 'checkbox', value: d, checked: days.includes(d), class: 'day' }), DAY_LABELS[d]))),
    h('label', {}, 'from ', h('input', { type: 'time', class: 'from', value: from, 'aria-label': 'From' })),
    h('label', {}, 'to ', h('input', { type: 'time', class: 'to', value: to, 'aria-label': 'To' })),
    h('button', { type: 'button', class: 'secondary small', onclick: () => { row.remove(); build(); } }, 'Remove'));
  return describeRow(row, 'window-row-help');
}

/** Tie every control in a row to the row's shared hint (in builder.html). */
function describeRow(row, id) {
  for (const control of row.querySelectorAll('input, button')) describe(control, document.getElementById(id));
  return row;
}

function areaRow({ lat = '', lon = '', radius_m = 50000 } = {}) {
  const row = h('div', { class: 'window-row' },
    h('label', {}, 'Latitude ', h('input', { type: 'number', step: 'any', class: 'lat', value: lat, min: -90, max: 90 })),
    h('label', {}, 'Longitude ', h('input', { type: 'number', step: 'any', class: 'lon', value: lon, min: -180, max: 180 })),
    h('label', {}, 'Radius (m) ', h('input', { type: 'number', step: '1', class: 'radius', value: radius_m, min: 10 })),
    h('button', { type: 'button', class: 'secondary small', onclick: () => { row.remove(); build(); } }, 'Remove'));
  return describeRow(row, 'area-row-help');
}

/** Set obj[key] when value is defined; returns obj. */
function put(obj, key, value) {
  if (value !== undefined) obj[key] = value;
  return obj;
}

/** The object when it has any key, else undefined. */
const nonEmpty = obj => Object.keys(obj).length ? obj : undefined;

/** Read the form into one grant object. */
function readGrant() {
  const grant = { actions: readActions() };
  put(grant, 'resources', listOrUndefined(form.elements.resources.value));
  put(grant, 'when', readWhen());
  put(grant, 'where', readWhere());
  put(grant, 'net', readNet());
  put(grant, 'limits', readLimits());
  put(grant, 'require', readRequire());
  return grant;
}

/** The checked catalog actions, then any extra ones typed in. */
function readActions() {
  const actions = [...catalogBox.querySelectorAll('input[type="checkbox"]:checked')].map(i => i.value);
  for (const extra of listOrUndefined(form.elements.extra_actions.value) || []) if (!actions.includes(extra)) actions.push(extra);
  return actions;
}

/** One weekly window row: days (left out when all seven), from and to (00:00 as an end is 24:00). */
function readWindow(row) {
  const days = [...row.querySelectorAll('.day:checked')].map(i => i.value);
  const w = {};
  if (days.length !== 7) w.days = days;
  const to = row.querySelector('.to').value;
  w.from = row.querySelector('.from').value; w.to = to === '00:00' ? '24:00' : to;
  return w;
}

/** The grant's when: weekly windows and the not_before/not_after bounds, in the chosen zone. */
function readWhen() {
  const tz = form.elements.tz.value;
  const when = {};
  if (form.elements.use_windows.checked) {
    const windows = [...document.querySelectorAll('#windows .window-row')].map(readWindow);
    if (windows.length) { when.tz = tz; when.windows = windows; }
  }
  const nb = zonedToEpoch(form.elements.not_before.value, tz); const na = zonedToEpoch(form.elements.not_after.value, tz);
  if (nb !== null) when.not_before = nb;
  if (na !== null) when.not_after = na;
  return nonEmpty(when);
}

/** The grant's where, or undefined when no location source is chosen. */
function readWhere() {
  const source = form.elements.source.value;
  if (!source) return undefined;
  const where = { source };
  put(where, 'countries', listOrUndefined(form.elements.countries.value.toUpperCase()));
  put(where, 'regions', listOrUndefined(form.elements.regions.value.toUpperCase()));
  const areas = [...document.querySelectorAll('#areas .window-row')].map(row => ({ lat: numberOrUndefined(row.querySelector('.lat').value), lon: numberOrUndefined(row.querySelector('.lon').value), radius_m: numberOrUndefined(row.querySelector('.radius').value) }));
  if (areas.length) where.areas = areas;
  put(where, 'networks', listOrUndefined(form.elements.networks.value));
  return where;
}

/** The grant's limits: uses, monthly spend, output tokens, and the payer, link and tool lists. */
function readLimits() {
  const limits = {};
  const count = numberOrUndefined(form.elements.uses_count.value);
  if (count !== undefined) limits.uses = { count, per: form.elements.uses_per.value };
  put(limits, 'spend_usd_per_month', numberOrUndefined(form.elements.spend.value));
  put(limits, 'max_output_tokens', numberOrUndefined(form.elements.max_output_tokens.value));
  put(limits, 'payers', listOrUndefined(form.elements.payers.value));
  put(limits, 'links', listOrUndefined(form.elements.links.value));
  put(limits, 'tools', listOrUndefined(form.elements.tools.value));
  return nonEmpty(limits);
}

/** Gates (spec/evaluation.md §3.6): one entry, any of the listed gates approves. */
function readGates(require) {
  const gates = listOrUndefined(form.elements.gates.value);
  if (!gates) return;
  const entry = { any: gates };
  put(entry, 'timeout_s', numberOrUndefined(form.elements.gate_timeout.value));
  if (form.elements.gate_on_timeout.value) entry.on_timeout = form.elements.gate_on_timeout.value;
  require.gates = [entry];
  put(require, 'gates_reuse_s', numberOrUndefined(form.elements.gates_reuse_s.value));
}

/** The grant's require: online, step-up, gates, attestation, verified boot and app ids. */
function readRequire() {
  const require = {};
  if (form.elements.online.checked) require.online = true;
  if (form.elements.step_up.checked) require.step_up = true;
  readGates(require);
  if (form.elements.attestation.value) require.attestation = form.elements.attestation.value;
  if (form.elements.verified_boot.checked) require.verified_boot = true;
  const appIds = form.elements.app_ids.value.split(/[\s,]+/).filter(Boolean);
  if (appIds.length) require.app_ids = appIds;
  return nonEmpty(require);
}

/** Where named address lists are published: the issuer's status origin. */
const listUri = id => location.origin === 'https://devicebasedauth.org' ? `https://status.devicebasedauth.org/v1/addresses/${id}` : `${location.origin}/status/v1/addresses/${id}`;

/** The form's net.client (done/network_constraints.md), or undefined when it sets nothing. */
function readNet() {
  const addresses = {};
  const cidrs = listOrUndefined(form.elements.net_cidrs.value); if (cidrs) addresses.cidrs = cidrs;
  const lists = listOrUndefined(form.elements.net_lists.value); if (lists) addresses.lists = lists.map(id => ({ id, uri: listUri(id) }));
  const names = listOrUndefined(form.elements.net_dns.value.toLowerCase()); if (names) addresses.dns = { names };
  const client = {};
  if (Object.keys(addresses).length) client.addresses = addresses;
  const max = numberOrUndefined(form.elements.net_rtt.value);
  if (max !== undefined) {
    client.latency = { max_rtt_ms: max };
    const samples = numberOrUndefined(form.elements.net_samples.value); if (samples !== undefined) client.latency.samples = samples;
    const reuse = numberOrUndefined(form.elements.net_reuse.value); if (reuse !== undefined) client.latency.reuse_s = reuse;
  }
  return Object.keys(client).length ? { client } : undefined;
}

let signingMs = null;

/** This browser's ES256 signing time (the median of 15), which every timed round trip includes. */
async function measureSigning() {
  $('#signing-time').textContent = 'Measuring…';
  const { privateKey } = await generateKeyPair(false);
  const times = [];
  for (let i = 0; i < 15; i++) {
    const start = performance.now();
    await signJws({ typ: 'dpop+jwt' }, { i }, privateKey);
    times.push(performance.now() - start);
  }
  signingMs = times.sort((a, b) => a - b)[7];
  $('#signing-time').textContent = `${signingMs.toFixed(1)} ms per signature with a WebCrypto key here; a hardware key is slower.`;
  build();
}

/** Warn when the round-trip limit leaves under 10 ms for the network after signing. */
function showRttBudget(grant) {
  const max = grant.net?.client?.latency?.max_rtt_ms;
  const budget = typeof max === 'number' && signingMs !== null ? max - signingMs : null;
  replace($('#rtt-budget'), budget !== null && budget < 10
    ? notice('warn', `Only ${Math.max(0, budget).toFixed(1)} ms is left for the network after signing (${signingMs.toFixed(1)} ms). Jitter alone can exceed that; raise the limit or use more samples.`)
    : null);
}

/** The audiences a credential with this grant must name: one per action namespace. */
function audiencesFor(grant) {
  const names = new Set();
  for (const action of grant.actions) {
    const match = audiences.find(a => a.namespace === action.split(':')[0]);
    if (match) names.add(match.name);
  }
  if (!names.size && form.elements.audience.value) names.add(form.elements.audience.value);
  return [...names];
}

const areaOf = row => ({ lat: numberOrUndefined(row.querySelector('.lat').value), lon: numberOrUndefined(row.querySelector('.lon').value), radius_m: numberOrUndefined(row.querySelector('.radius').value) });

const preciseRows = () => form.elements.source.value ? [...document.querySelectorAll('#areas .window-row')].filter(row => isPreciseArea(areaOf(row))) : [];

/**
 * Warn about circles that pinpoint a place (they are readable by every site), and offer coarser
 * ones. Rendered only when the state changes, so a click is never lost to a re-render on blur.
 */
function showAreaPrivacy() {
  const box = $('#area-privacy');
  const precise = preciseRows().length > 0;
  if (precise === !!box.firstChild) return;
  if (!precise) { replace(box); return; }
  replace(box, notice('warn', h('p', {}, PRECISE_AREA_WARNING),
    withHelp(h('button', { type: 'button', class: 'secondary small', id: 'coarsen-areas', onclick: () => {
      for (const row of preciseRows()) {
        const coarse = coarsenArea(areaOf(row));
        row.querySelector('.lat').value = coarse.lat; row.querySelector('.lon').value = coarse.lon; row.querySelector('.radius').value = coarse.radius_m;
      }
      build();
    } }, 'Use coarse areas (about 1 km)'), 'Rounds each precise area\'s centre to two decimal places and widens its radius to at least 1 km, still covering the area you drew. You can edit the result.')));
}

function build() {
  const grant = readGrant();
  const problems = validateGrant(grant, 'grant');
  const json = pretty(grant);
  $('#grant-json').textContent = json;
  replace($('#validation'), problems.length
    ? notice('error', h('strong', {}, 'Not valid yet: '), h('ul', { id: 'problems' }, problems.map(p => h('li', {}, p))))
    : notice('success', 'Valid grant.'));
  replace($('#english'), h('li', {}, describeGrant(grant)));
  showAreaPrivacy();
  showRttBudget(grant);
  const aud = audiencesFor(grant);
  const name = form.elements.device_name.value.trim() || 'My device';
  const days = Math.round(Number(form.elements.days.value) || 30);
  const lifetime = days * 86400;
  const origin = location.origin;
  const official = origin === 'https://devicebasedauth.org';
  $('#cli-command').textContent = `${official ? '' : `DBA_ORIGIN=${origin} `}dba enroll --aud ${aud.join(',') || 'SITE'} --grant ${shellQuote(JSON.stringify(grant))} --name ${shellQuote(name)} --lifetime ${lifetime}`;
  $('#sdk-snippet').textContent = [
    `import { DBA } from '${origin}/sdk/dba.js';`,
    '',
    `const dba = new DBA(${official ? '' : `{ origin: '${origin}' }`});`,
    '// Call enroll() from a click handler: it opens the approval window.',
    'if (!await dba.ready()) {',
    `  await dba.enroll({ aud: ${JSON.stringify(aud)}, grants: [${JSON.stringify(grant)}], device: { name: ${JSON.stringify(name)} }, lifetime_seconds: ${lifetime} });`,
    '}',
    `const response = await dba.fetch('https://${aud[0] || 'example.com'}/api/…');`
  ].join('\n');
  try { sessionStorage.setItem('dba-builder-grant', JSON.stringify(grant)); } catch { /* optional */ }
}

async function showCatalog(name) {
  replace(catalogBox, h('p', { class: 'muted small' }, 'Loading actions…'));
  try {
    if (!catalogs.has(name)) catalogs.set(name, await api(`/api/v1/audiences/${encodeURIComponent(name)}`, { auth: false }));
    const audience = catalogs.get(name);
    $('#audience-description').textContent = audience.description || '';
    const shared = $('#catalog-help');
    const all = describe(h('input', { type: 'checkbox', value: `${audience.namespace}:*`, class: 'all-actions' }), shared);
    const allHint = hint('Every action on this site, including ones it adds later. Tick it only for a device you would trust with all of them.');
    replace(catalogBox,
      h('div', { class: 'check-field' }, h('label', { class: 'check' }, describe(all, allHint), h('span', {}, h('code', {}, `${audience.namespace}:*`), ' — every action, including future ones')), allHint),
      (audience.catalog || []).map(entry => {
        // The description comes from the site's catalog: text only, never markup.
        const box = describe(h('input', { type: 'checkbox', value: entry.action }), shared);
        const said = entry.description ? hint(entry.description) : null;
        if (said) { said.classList.add('hint-line'); describe(box, said); }
        return h('div', { class: 'check-field' }, h('label', { class: 'check catalog-action' }, box, h('span', {}, h('code', {}, entry.action))), said);
      }));
  } catch (error) { replace(catalogBox, notice('warn', `Could not load the catalog: ${error.message}. Type actions under “Other actions”.`)); }
  build();
}

/** The page itself names only `link`, which every server takes; say the others where this one takes them. */
async function namePayers() {
  const { model_payers: payers } = await getConfig();
  if (payers.length > 1) replace($('#payers-help'), 'Who pays for model calls, in order of preference, from ', payers.map((p, i) => [i ? ', ' : '', h('code', {}, p)]), '. Your balance is used only if listed.');
}

async function init() {
  namePayers().catch(() => { /* the hint names link, which always works */ });
  replace(form.elements.tz, timeZones().map(z => h('option', { value: z }, z)));
  form.elements.tz.value = localZone();
  $('#windows').append(windowRow());
  $('#add-window').addEventListener('click', () => { $('#windows').append(windowRow()); form.elements.use_windows.checked = true; build(); });
  $('#measure-signing').addEventListener('click', () => measureSigning().catch(error => { $('#signing-time').textContent = `Could not measure: ${error.message}`; }));
  $('#add-area').addEventListener('click', () => { $('#areas').append(areaRow()); build(); });
  form.elements.source.addEventListener('change', () => { $('#where-fields').hidden = !form.elements.source.value; });
  form.addEventListener('input', build);
  form.addEventListener('change', build);
  form.addEventListener('submit', event => event.preventDefault());
  const copies = [
    [copyButton('Copy JSON', () => $('#grant-json').textContent, { id: 'copy-json' }), 'Copies the grant, to paste into a credential request, an app manifest or the policy playground.'],
    [copyButton('Copy dba enroll command', () => $('#cli-command').textContent, { id: 'copy-cli' }), 'Copies a command that enrolls the computer it runs on with this grant. Running it makes a key there and asks you to approve; approving issues a credential and charges your balance.'],
    [copyButton('Copy SDK snippet', () => $('#sdk-snippet').textContent, { id: 'copy-sdk' }), 'Copies browser code that enrolls the browser running it with this grant, after the owner approves in a pop-up window.']
  ];
  $('#copy-actions').append(...copies.map(([button]) => button));
  $('#copy-actions').after(buttonHelp(copies));
  $('#to-playground').addEventListener('click', () => { try { sessionStorage.setItem('dba-playground-credential', JSON.stringify([readGrant()])); } catch { /* optional */ } });
  try { audiences = (await api('/api/v1/audiences', { auth: false })).items; }
  catch (error) { audiences = []; replace(catalogBox, notice('warn', `Could not load audiences: ${error.message}`)); }
  replace(form.elements.audience, audiences.map(a => h('option', { value: a.name }, `${a.name} (${a.namespace}:…)`)));
  form.elements.audience.addEventListener('change', () => showCatalog(form.elements.audience.value));
  const preferred = audiences.find(a => a.name === 'hashbin.org') || audiences[0];
  if (preferred) { form.elements.audience.value = preferred.name; await showCatalog(preferred.name); } else build();
}

init();

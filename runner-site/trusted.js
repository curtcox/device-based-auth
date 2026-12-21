/**
 * The docs runner's trusted frame (todo/interactive_docs.md §5), served from its own registrable
 * domain so no cookie of the four sites can ever reach it. It holds the runner's device keys
 * (non-extractable, IndexedDB, through the browser SDK), signs, prices and sends every request,
 * asks the reader to confirm each billable call (reads are charged without asking), and renders all output itself from structured
 * data. The reader's code runs in a nested sandboxed frame (code.html) that has no network at all
 * and reaches the network only by asking this frame.
 */
import { DBA } from './sdk/dba.js';
import { createPricedFetch, operationMatcher, runHttpCell, fillTemplate, siblingManifest, RunStopped } from './kit/runner-core.js';
import { transcriptFetch } from './kit/transcript.js';
import { escapeHtml, safeHref } from './kit/escape.js';

const PROTOCOL = 1;
const RUN_MS = 60000;
const HISTORY_KEY = 'dba-runner-history';
const config = await (await fetch('config.json')).json();
const root = document.getElementById('runner');
const runnerOrigin = location.origin;
/** The runner's credential for devicebasedauth.org itself: only non-sensitive actions (§5.2). */
const dba = new DBA({ origin: config.sites.dba, name: 'docs-runner' });
/** The composite-manifest credential for the sibling sites, with per-site and combined budgets. */
const siblings = new DBA({ origin: config.sites.dba, name: 'docs-runner-siblings' });
await Promise.all([dba.ready(), siblings.ready()]);

let embedder = null; let run = null; let lastExample = null;
const CREATING = { 'dba:op/post_api_v1_credentials': 'dba:credential', 'dba:op/post_api_v1_links': 'dba:provider_link', 'dba:op/post_api_v1_address_lists': 'dba:address_list', 'dba:op/post_api_v1_keys': 'dba:api_key' };

const post = message => { if (embedder) window.parent.postMessage(message, embedder); };
new ResizeObserver(() => post({ type: 'height', px: document.documentElement.scrollHeight + 4 })).observe(document.body);

/** Operations of the four sites, from their dba-docs/1 manifests (only documented calls are sent). */
let operationsPromise = null;
function operations() {
  return operationsPromise ||= Promise.all(Object.values(config.sites).map(async origin => {
    try {
      const get = async path => (await fetch(`${origin}${path}`, { credentials: 'omit' })).json();
      const head = await get('/docs/manifest.json');
      const parts = head.shards ? await Promise.all(head.shards.filter(path => path.includes('operation')).map(get)) : [head];
      return parts.flatMap(part => part.entries || []).filter(entry => entry.kind === 'operation').map(entry => ({ ...entry, origin, docs: entry.url.startsWith('/') ? `${head.origin}${entry.url}` : entry.url }));
    } catch { return []; }
  })).then(lists => lists.flat());
}

// ---- rendering ---------------------------------------------------------------------------
const h = (strings, ...values) => strings.reduce((out, string, i) => out + string + (i < values.length ? escapeHtml(values[i]) : ''), '');
const usd = microdollars => `$${(microdollars / 1e6).toFixed(6).replace(/0{1,4}$/, '')}`;

function sessionHtml() {
  const lines = [];
  if (dba.credential && dba.expiresIn() > 0) lines.push(h`Connected: device ${dba.payload.sub} of ${dba.payload.acct}, for ${Math.round(dba.expiresIn() / 3600)} more hours.`);
  else lines.push('Not connected. Preview needs no account; a live run asks you to approve this runner first.');
  if (siblings.credential && siblings.expiresIn() > 0) lines.push(h`Sibling sites: ${siblings.payload.aud.join(', ')}.`);
  const connected = (dba.credential && dba.expiresIn() > 0) || siblings.credential;
  return `<div class="session"><p>${lines.join(' ')}</p>${connected ? '<button type="button" class="secondary" data-act="end">End session</button>' : ''} <button type="button" class="secondary" data-act="history">Recent runs</button></div>`;
}

function render(body = '') {
  root.innerHTML = `<header><strong>Example runner</strong> <span class="muted">${escapeHtml(runnerOrigin)}</span></header>${sessionHtml()}<div id="body">${body}</div>`;
}
const bodyEl = () => document.getElementById('body');
function append(html) { bodyEl().insertAdjacentHTML('beforeend', html); }
render('<p class="muted">Waiting for an example.</p>');

root.addEventListener('click', async event => {
  const act = event.target.closest('button')?.dataset.act;
  if (act === 'end') await endSession();
  if (act === 'history') showHistory();
  if (act === 'stop') stopRun('Stopped.');
  if (act === 'extend' && run) { run.deadline += RUN_MS; event.target.remove(); }
});

function showHistory() {
  const history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  render(history.length ? `<h2>Recent runs</h2><ol class="history">${history.map(item => h`<li>${new Date(item.at).toLocaleString()}: ${item.title} (${item.mode}) — ${item.ok ? 'finished' : 'stopped'}, spent ${item.spent} µ$</li>`).join('')}</ol>` : '<p>No runs yet.</p>');
}

/** Credentials a wider one replaced, kept only until they are revoked. */
const replaced = [];
/** The device as it is now: a later enrollment changes its state but not this copy's. */
const copyOf = device => Object.assign(Object.create(device), { state: { ...device.state } });
/** Revoke one credential and keep the key. False when it may still be active. */
async function revoked(device) {
  if (!device.credential || device.expiresIn() <= 0) return true;
  try { await device.api('/api/v1/self/revoke', { method: 'POST', auth: true, confirm: false }); return true; } catch (error) { return error.code === 'revoked'; }
}
async function revokeReplaced() {
  for (const old of replaced.splice(0)) if (!(await revoked(old))) replaced.push(old);
}

async function endSession() {
  await revokeReplaced();
  let left = replaced.splice(0).length;
  for (const device of [dba, siblings]) {
    await device.ready(); // another tab may have stored a newer credential since
    if (!(await revoked(device))) left += 1;
    await device.forget();
  }
  render(left
    ? h`<p class="error">Session ended and the runner's keys deleted, but ${left} of its credentials could not be revoked. Without the key they cannot be used, and they expire within 24 hours; to stop them now, revoke "devicebasedauth.org docs runner" on the dashboard.</p>`
    : '<p>Session ended: the runner\'s credentials are revoked and its keys deleted.</p>');
}

// ---- connecting --------------------------------------------------------------------------
const actionsOf = grants => [...new Set((grants || []).flatMap(grant => grant.actions || []))].sort();
const missingActions = (device, needed) => {
  if (!device.credential || device.expiresIn() <= 0) return needed;
  const held = new Set(actionsOf(device.payload.grants));
  return needed.filter(action => !held.has(action));
};

function connectPanel(example, missing, needsSiblings) {
  return new Promise(resolve => {
    append(`<div class="card" id="connect"><p>To run this on production, approve this runner on devicebasedauth.org. It gets its own device key, kept in this browser, and ${missing.length ? h`only these actions: ${missing.join(', ')}` : 'no new actions'}${needsSiblings ? ', plus one credential for the sibling sites with $0.50 a month per site and $1 combined' : ''}, for 24 hours. Security settings are never given to the runner.</p><button type="button" id="approve">Approve on devicebasedauth.org</button> <button type="button" class="secondary" id="cancel">Cancel</button></div>`);
    document.getElementById('cancel').addEventListener('click', () => resolve(false));
    document.getElementById('approve').addEventListener('click', async () => {
      const card = document.getElementById('connect');
      card.insertAdjacentHTML('beforeend', '<p class="muted">Waiting for your approval in the window that opened…</p>');
      try {
        if (missing.length) {
          const held = dba.credential && dba.expiresIn() > 0 ? actionsOf(dba.payload.grants) : [];
          const narrower = held.length ? copyOf(dba) : null;
          await dba.enroll({ aud: [config.audiences.dba], grants: [{ actions: [...new Set([...held, ...missing])].sort() }], device: { name: 'devicebasedauth.org docs runner', kind: 'browser' }, lifetime_seconds: 86400 });
          if (narrower) { replaced.push(narrower); await revokeReplaced(); }
        }
        if (needsSiblings) await siblings.enroll({ manifest: siblingManifest(example, runnerOrigin, config.audiences), device: { name: 'devicebasedauth.org docs runner', kind: 'browser' }, lifetime_seconds: 86400 });
        resolve(true);
      } catch (error) { card.insertAdjacentHTML('beforeend', h`<p class="error">Not approved: ${error.message}</p>`); resolve(false); }
    });
  });
}

// ---- confirmations -----------------------------------------------------------------------
function confirmPanel(quote) {
  return new Promise(resolve => {
    const id = `confirm-${Math.random().toString(36).slice(2)}`;
    append(`<div class="card confirm" id="${id}"><p><strong>Confirm a billable call</strong></p><dl><dt>Operation</dt><dd>${h`${quote.operation}`}</dd><dt>Price</dt><dd>${h`${quote.price_microdollars} µ$ (${usd(quote.price_microdollars)})`}</dd><dt>Your balance</dt><dd>${quote.balance_microdollars === null ? 'not shown to this runner' : h`${quote.balance_microdollars} µ$ on ${quote.site}`}</dd></dl><button type="button" data-c="one">Confirm</button> <label>or confirm all up to <input type="number" min="0" step="1" value="${Math.max(quote.price_microdollars, run?.example.cost || 0)}"> µ$ this run</label> <button type="button" class="secondary" data-c="all">Confirm all</button> <button type="button" class="secondary" data-c="no">Do not send</button></div>`);
    const card = document.getElementById(id);
    card.addEventListener('click', event => {
      const choice = event.target.closest('button')?.dataset.c;
      if (!choice) return;
      if (choice === 'all') run.allowance = Math.max(0, (Number(card.querySelector('input').value) || 0) - quote.price_microdollars);
      card.querySelectorAll('button, input').forEach(el => { el.disabled = true; });
      card.insertAdjacentHTML('beforeend', `<p class="muted">${choice === 'no' ? 'Not sent.' : 'Confirmed.'}</p>`);
      resolve(choice !== 'no');
    });
  });
}

// ---- the code frame ----------------------------------------------------------------------
function codeFrame() {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.className = 'code-frame';
    frame.title = 'Sandbox for the example code (no network)';
    frame.src = 'code.html';
    const timer = setTimeout(() => reject(new Error('the sandbox did not start')), 10000);
    frame.addEventListener('error', () => reject(new Error('the sandbox did not load')));
    const onReady = event => { if (event.source === frame.contentWindow && event.data?.type === 'ready') { clearTimeout(timer); window.removeEventListener('message', onReady); resolve(frame); } };
    window.addEventListener('message', onReady);
    document.body.append(frame);
  });
}

function runCell(frame, source, scope, fetcher) {
  return new Promise((resolve, reject) => {
    const id = Math.random().toString(36).slice(2);
    const onMessage = async event => {
      if (event.source !== frame.contentWindow) return;
      const message = event.data || {};
      if (message.type === 'log') append(`<pre class="log">${escapeHtml(String(message.text).slice(0, 20000))}</pre>`);
      if (message.type === 'show') append(showHtml(message.kind, message.data));
      if (message.type === 'fetch') {
        try {
          const response = await fetcher(String(message.url), { method: message.method, headers: message.headers || {}, body: message.body ?? undefined });
          const headers = [...response.headers].filter(([name]) => /^(content-type|x-dba-|x-cost-|x-balance-)/i.test(name));
          frame.contentWindow.postMessage({ type: 'fetch-result', reqId: message.reqId, ok: true, status: response.status, headers, body: await response.text() }, '*');
        } catch (error) {
          frame.contentWindow.postMessage({ type: 'fetch-result', reqId: message.reqId, ok: false, error: error.message, code: error.code || 'error' }, '*');
          if (error instanceof RunStopped) { window.removeEventListener('message', onMessage); reject(error); }
        }
      }
      if (message.type === 'cell-done' && message.id === id) { window.removeEventListener('message', onMessage); resolve(message.state || {}); }
      if (message.type === 'cell-error' && message.id === id) { window.removeEventListener('message', onMessage); reject(new Error(message.message)); }
    };
    window.addEventListener('message', onMessage);
    frame.contentWindow.postMessage({ type: 'run-cell', id, source, scope }, '*');
  });
}

function showHtml(kind, data) {
  if (kind === 'table' && Array.isArray(data) && data.length && typeof data[0] === 'object') {
    const columns = [...new Set(data.slice(0, 200).flatMap(row => Object.keys(row || {})))].slice(0, 12);
    return `<table><thead><tr>${columns.map(c => `<th>${escapeHtml(c)}</th>`).join('')}</tr></thead><tbody>${data.slice(0, 200).map(row => `<tr>${columns.map(c => `<td>${escapeHtml(typeof row?.[c] === 'object' ? JSON.stringify(row[c]) : row?.[c] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  }
  return `<pre class="show">${escapeHtml(JSON.stringify(data, null, 2).slice(0, 20000))}</pre>`;
}

function callHtml(call, ops) {
  const op = ops.find(entry => entry.id === call.operation);
  const path = (() => { try { const u = new URL(call.url); return u.origin + u.pathname; } catch { return call.url; } })();
  return `<p class="call"><code>${h`${call.method} ${path}`}</code> → ${h`${call.status ?? 'not sent'}`}${op ? ` <a href="${escapeHtml(safeHref(op.docs))}" target="_blank" rel="noopener">${h`${op.id.split('/')[1]}`}</a>` : ''}${call.charged ? h` · ${call.charged} µ$` : ''}</p>`;
}

// ---- runs --------------------------------------------------------------------------------
function stopRun(reason) {
  if (!run) return;
  run.stopped = reason;
  run.frame?.remove();
  run.reject?.(new RunStopped(reason, 'stopped'));
}

async function startRun(mode, example) {
  if (run) return;
  lastExample = example;
  render(h`<h2>${example.title}</h2>`);
  run = { mode, example, allowance: 0, deadline: Date.now() + RUN_MS, created: [], calls: [] };
  const state = {};
  let ok = false; let error = null; let failure = { step: null, code: null };
  try {
    const ops = await operations();
    const sites = mode === 'preview' ? config.preview_sites : config.sites;
    const { fetcher, dbaView } = mode === 'preview' ? previewFetcher(example, ops) : await liveFetcher(example, ops);
    const guarded = guardedFetch(fetcher);
    run.frame = example.steps.some(step => step.language === 'javascript') ? await codeFrame() : null;
    for (const [index, step] of example.steps.entries()) {
      failure.step = index;
      await runStep(step, index, { state, sites, dba: dbaView }, guarded);
      for (const handoff of (example.handoffs || []).filter(item => item.after === index)) {
        if (mode === 'live') await handoffPanel(handoff, { state, sites, dba: dbaView });
        else append(h`<div class="card"><p><strong>${handoff.title}</strong></p><p class="muted">On the dashboard: in a live run you make this change there yourself, and the recording continues from what CI made as the owner.</p></div>`);
      }
    }
    ok = true;
    append('<p class="ok">Finished.</p>');
  } catch (caught) {
    error = caught.message;
    failure = { step: failure.step, code: caught instanceof RunStopped ? caught.code : 'step_error' };
    append(h`<p class="error">${caught.message}</p>`);
    if (caught.deposit_url) append(`<p><a href="${escapeHtml(safeHref(caught.deposit_url))}" target="_blank" rel="noopener">Add credit</a></p>`);
  } finally {
    finishRun(example, { mode, ok, error, failure });
  }
}

/** A preview: every request is answered from the run CI recorded. */
function previewFetcher(example, ops) {
  if (!example.transcript) throw new RunStopped('This example has no recorded run to preview.', 'no_transcript');
  append('<p class="muted">Preview: every request is answered from the run CI recorded. Nothing is sent and nothing is charged.</p>');
  const recorded = transcriptFetch(example.transcript);
  const fetcher = async (url, init) => { const response = await recorded(url, init); run.calls.push({ method: (init.method || 'GET').toUpperCase(), url, status: response.status, charged: 0, operation: example.transcript.calls[run.calls.length]?.operation }); append(callHtml(run.calls.at(-1), ops)); return response; };
  return { fetcher, dbaView: example.transcript.dba };
}

/** A live run: connect if the example needs more, then send each request priced, signed by the right device. */
async function liveFetcher(example, ops) {
  const needed = actionsOf(example.grants);
  const missing = missingActions(dba, needed);
  const needsSiblings = example.sites.some(site => site !== 'dba') && (!siblings.credential || siblings.expiresIn() <= 0);
  if ((missing.length || needsSiblings) && !(await connectPanel(example, missing, needsSiblings))) throw new RunStopped('Not connected.', 'not_connected');
  render(h`<h2>${example.title}</h2>`);
  append(h`<p class="muted">Live run on production with your account. Reads are charged as they run, with the cost beside each; every other paid call shows its price and waits for you. Limit ${RUN_MS / 1000} s and 100 requests.</p>`);
  append('<p><button type="button" class="secondary" data-act="stop">Stop</button> <button type="button" class="secondary" data-act="extend">Give it another minute</button></p>');
  const audienceOf = url => Object.entries(config.sites).find(([, origin]) => origin === new URL(url).origin)?.[0] || 'dba';
  const priced = createPricedFetch({
    origins: [...Object.values(config.sites), ...(config.extra_origins || [])], send: request => fetch(request),
    authorize: async (method, url, { nonce } = {}) => {
      const device = audienceOf(url) === 'dba' ? dba : siblings;
      if (!device.credential) throw new RunStopped(`No credential for ${new URL(url).origin}`, 'not_connected');
      if (nonce) device.nonces.set(new URL(url).origin, nonce);
      return device.headers(method, url);
    },
    operationFor: (method, url) => {
      const op = operationMatcher(ops)(method, url);
      if (!op) throw new RunStopped(`Refused: ${method} ${new URL(url).pathname} is not a documented operation of ${new URL(url).origin}`, 'undocumented_operation');
      return op;
    },
    allowance: 0, requestLimit: 100,
    confirm: async quote => {
      if (run.allowance >= quote.price_microdollars) { run.allowance -= quote.price_microdollars; return true; }
      return confirmPanel(quote);
    },
    record: entry => recordCall(entry, ops)
  });
  run.priced = priced;
  const dbaView = { thumbprint: dba.state?.publicJwk ? await thumbprint(dba.state.publicJwk) : null, publicJwk: dba.state?.publicJwk || null, credential: dba.credential, payload: dba.payload };
  return { fetcher: priced.fetch, dbaView };
}

/** Show a live call, note what it created, and keep the runner's credential when a step renews it. */
function recordCall(entry, ops) {
  run.calls.push(entry); append(callHtml(entry, ops));
  const kind = CREATING[entry.operation];
  if (kind && entry.status < 300) entry.response?.clone().json().then(body => { run.created.push({ kind, id: body.cid || body.id || body.name || '?' }); }).catch(() => {});
  // The runner's own credential renewed by a step: keep the new version, or the runner's
  // next renewal would be refused as superseded.
  if (entry.status === 200 && entry.method === 'POST' && new URL(entry.url).pathname === `/api/v1/credentials/${dba.payload?.cid}/renew`) {
    entry.response?.clone().json().then(async body => { if (body.credential && !body.rotated) { dba.state = { ...dba.state, credential: body.credential }; await dba.save(); } }).catch(() => {});
  }
}

/** The fetch a step gets: no key rotation, and nothing after the run's time is up or it was stopped. */
function guardedFetch(fetcher) {
  return async (url, init) => {
    // Rotation would bind the runner's credential to a key the edited code made and holds.
    if (/\/api\/v1\/credentials\/[^/]+\/renew$/.test(new URL(url).pathname) && String(init?.body || '').includes('new_key_proof')) throw new RunStopped('Refused: the runner keeps its own key, so a step may renew its credential but not rotate it.', 'rotation_refused');
    if (Date.now() > run.deadline) throw new RunStopped('Out of time: the run passed its limit.', 'time_limit'); if (run.stopped) throw new RunStopped(run.stopped, 'stopped'); return fetcher(url, init); };
}

/** Run one step (an HTTP cell here, JS in the code frame) until it ends, the run is stopped, or time is up. */
async function runStep(step, index, scope, guarded) {
  const { state } = scope;
  append(h`<h3>${index + 1}. ${step.name.replace(/-/g, ' ')}</h3>`);
  const work = step.language === 'http'
    ? runHttpCell(step.source, scope, guarded).then(result => { state[step.name.replace(/-([a-z0-9])/g, (_, c) => c.toUpperCase())] = result.body; append(showHtml('json', result.body)); })
    : runCell(run.frame, step.source, scope, guarded).then(next => Object.assign(state, next));
  await Promise.race([work, new Promise((_, reject) => { run.reject = reject; const tick = setInterval(() => { if (Date.now() > run.deadline) { clearInterval(tick); reject(new RunStopped('Out of time: the run passed its limit.', 'time_limit')); } }, 500); work.finally(() => clearInterval(tick)); })]);
}

/** After a run: what it spent and created, a way to report a failure, the history entry, and the done message. */
function finishRun(example, { mode, ok, error, failure }) {
  run.frame?.remove();
  const spent = run.calls.reduce((sum, call) => sum + (call.charged || 0) + (call.quote_cost || 0), 0);
  const bySite = run.priced ? run.priced.totals().spent : {};
  append(`<div class="totals"><strong>Spent this run:</strong> ${h`${spent} µ$ (${usd(spent)})`}${Object.keys(bySite).length ? ` — ${Object.entries(bySite).map(([site, amount]) => h`${new URL(site).host} ${amount} µ$`).join(', ')}` : ''}</div>`);
  if (run.created.length) append(`<div class="card"><p><strong>Created by this run</strong></p><ul>${run.created.map(item => h`<li>${item.kind}: ${item.id}</li>`).join('')}</ul>${example.cleanup_note ? h`<p>${example.cleanup_note}</p>` : ''}<p class="muted">They stay until you remove them on the dashboard.</p></div>`);
  if (!ok && mode === 'live') append('<p><button type="button" class="secondary" id="report">Report a problem</button></p>');
  document.getElementById('report')?.addEventListener('click', () => reportPanel(example, failure));
  const history = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
  history.unshift({ at: Date.now(), id: example.id, title: example.title, mode, ok, spent });
  localStorage.setItem(HISTORY_KEY, JSON.stringify(history.slice(0, 50)));
  post({ type: 'done', ok, error });
  run = null;
}

async function thumbprint(jwk) {
  const json = JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y });
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(json)));
  return btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** A security-setting step is done by the reader on the dashboard, never by the runner (§5.2). */
function handoffPanel(handoff, scope) {
  return new Promise(resolve => {
    // The dashboard fills only forms it allows and never submits; the reader checks and submits.
    const prefill = { form: handoff.form, fields: fillTemplate(handoff.fields || {}, scope) };
    const url = `${new URL(config.dashboard).origin}${handoff.page}&prefill=${encodeURIComponent(JSON.stringify(prefill))}`;
    append(`<div class="card"><p><strong>${h`${handoff.title}`}</strong></p><p>This step changes a security setting, so you make it on the dashboard, through its own re-verification. The form there is filled in from this run; check it before you submit.</p><p><a href="${escapeHtml(safeHref(url))}" target="_blank" rel="noopener">Open the dashboard</a> <button type="button" class="secondary" data-handoff>I have done it, continue</button></p></div>`);
    bodyEl().querySelector('[data-handoff]:not([disabled])').addEventListener('click', event => { event.target.disabled = true; resolve(); });
  });
}

/** Opt-in problem report: shows exactly what will be sent, sends only that (§5.7). */
function reportPanel(example, failure) {
  const report = { example: example.id, step: failure.step, error_code: /^[a-z0-9_]{1,64}$/.test(failure.code || '') ? failure.code : null, kit: config.kit, note: '' };
  append(`<div class="card" id="report-card"><p>This report sends only:</p><pre class="show">${escapeHtml(JSON.stringify({ ...report, note: '(your note)' }, null, 2))}</pre><label>Note (optional) <textarea maxlength="500" rows="3"></textarea></label><p><button type="button">Send</button></p></div>`);
  const card = document.getElementById('report-card');
  card.querySelector('button').addEventListener('click', async () => {
    report.note = card.querySelector('textarea').value.slice(0, 500);
    const response = await fetch(`${config.sites.dba}/api/v1/docs/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(report), credentials: 'omit' }).catch(() => null);
    card.innerHTML = response?.ok ? '<p>Thank you: the report was sent.</p>' : '<p class="error">The report could not be sent.</p>';
  });
}

window.addEventListener('message', event => {
  if (event.source !== window.parent || !config.docs_origins.includes(event.origin)) return;
  if (embedder && event.origin !== embedder) return;
  const message = event.data;
  if (!message || typeof message !== 'object' || message.protocol !== PROTOCOL) return;
  if (message.type === 'hello') { embedder = event.origin; post({ type: 'ready', protocol: PROTOCOL }); post({ type: 'height', px: document.documentElement.scrollHeight + 4 }); }
  if (message.type === 'run' && message.example && Array.isArray(message.example.steps)) startRun(message.mode === 'live' ? 'live' : 'preview', message.example);
  if (message.type === 'stop') stopRun('Stopped.');
});
export { lastExample };

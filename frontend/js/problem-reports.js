/**
 * "Report a problem" (docs: /docs/problem-reports.html) on the pages people sign in, sign up,
 * approve, consent, recover and pair on. Loaded before each page's own script, so it sees the
 * page's first request and knows the address's fragment before the page clears it, only to keep
 * both out of a report. Without a topic in /api/public/config there is no button and no offer.
 */
import { Reporter, offerReport, openReportDialog, watchErrors } from '/vendor/subetha-reports/reports.js';
import { broke, createRecorder, recordingFetch } from '/lib/problem-recorder.js';
import { authMode, getConfig, localUser } from './auth.js';
import { onErrorShown } from './errors.js';
import { h, $, replace } from './html.js';
import { withHelp } from './help.js';
import { connectReports } from './report-offer.js';

/** This page's address, with or without the .html that Cloudflare leaves off. */
const PAGE = location.pathname.replace(/\.html$/, '');
const onDashboard = PAGE === '/app';
/** The dashboard's own section names (#gates) are the page's words; anything else in an address is not. */
const ownWord = text => onDashboard && /^[a-z-]{1,20}$/.test(text);
const plain = text => { try { return decodeURIComponent(text); } catch { return text; } };
const seen = new Set();

/** Every secret an address may carry: its fragment, whole and in parts, and what its query says. */
function rememberAddress() {
  const fragment = location.hash.slice(1);
  const parts = fragment.split(/[/&=]/).map(part => part.replace(/^(?:add|join)-/, ''));
  for (const text of [fragment, ...parts]) if (!ownWord(text)) seen.add(text).add(plain(text));
  for (const value of new URLSearchParams(location.search).values()) if (value.length >= 8) seen.add(value).add(encodeURIComponent(value));
}
rememberAddress();
window.addEventListener('hashchange', rememberAddress);

const send = globalThis.fetch.bind(globalThis);
const recorder = createRecorder({ Reporter, app: 'devicebasedauth.org', page: () => PAGE, secrets: () => [...seen, localUser()], fetch: send });
const dialog = { readers: `the people who run ${location.host}, and the software and AI agents they authorize,`, days: 30 };
// What fails before the page knows where reports go is offered once it does.
let ready = false;
let waiting = false;
let signedInAs = null;
/** The place of the offer beside the newest error, until its report is sent. */
let offered = null;

function offer() {
  if (offered?.isConnected) return;
  if (ready) offerReport(recorder.reporter, dialog);
  else waiting = true;
}

/** Signing in, signing up, approving, consenting, recovering or pairing: all these pages do, and the dashboard until signed in. */
const inCeremony = () => !onDashboard || !authMode();

onErrorShown(error => { if (recorder.error(error) && broke(error, inCeremony())) offer(); });
watchErrors({ error: error => recorder.error(error) }, { offer });
globalThis.fetch = recordingFetch({
  recorder, origin: location.origin, fetch: send,
  onEnd: ({ status }) => {
    const mode = authMode();
    if (mode !== signedInAs) { signedInAs = mode; recorder.step('sign-in changed', { mode: mode ?? 'signed out' }); }
    if (status >= 500 || (status === 0 && navigator.onLine !== false)) offer();
  }
});

/** The name this page's code gave an element. One made from data (`link-lnk_…`) is left out. */
const ownId = element => (/^[a-z]+(?:-[a-z]+){0,4}$/.test(element?.id ?? '') ? element.id : 'unnamed');
document.addEventListener('click', event => {
  const button = event.target.closest?.('button, a.button');
  if (button && button.id !== 'report-problem' && !button.closest('.report-offer')) recorder.step('pressed', { button: ownId(button), form: button.form ? ownId(button.form) : null });
}, true);
document.addEventListener('submit', event => recorder.step('submitted', { form: ownId(event.target) }), true);

/** The button, once this server says where reports go. */
function addButton() {
  const button = h('button', { type: 'button', class: 'link', id: 'report-problem', onclick: () => openReportDialog(recorder.reporter, dialog) }, 'Report a problem');
  $('.site-footer .bar').append(withHelp(button, 'Tells the people who run this site what went wrong. You see exactly what would be sent first, and nothing is sent until you agree.'));
}

const configured = getConfig().then(({ problem_reports: settings, git_sha: release }) => {
  ready = recorder.configure(settings, release);
  if (!ready) return;
  dialog.days = settings.days;
  addButton();
  if (waiting) offer();
}, () => { /* the page itself says it could not load; without the configuration there is nowhere to report to */ });

/** The offer inside an error's own notice; once a report is sent, its number, which outlives the dialog. */
function drawOffer(place) {
  const report = async () => {
    const number = await openReportDialog(recorder.reporter, dialog);
    if (!number) return;
    offered = null;
    replace(place, h('span', { tabindex: '-1' }, 'Reported. The number is ', h('strong', { class: 'mono' }, number), '. Quote it to ask about this, or to have the report deleted.'));
    place.firstChild.focus();
  };
  replace(place, withHelp(h('button', { type: 'button', class: 'secondary small', onclick: report }, 'Report this error'),
    'Tells the people who run this site, and gives you a number to quote. You see exactly what would be sent first, and nothing is sent until you agree.'));
}

/** Where to put the offer for an error, or for a refusal of the page's own (null). It replaces the one in the corner. */
function beside(error) {
  if (error) { recorder.error(error); if (!broke(error, inCeremony())) return null; }
  offered?.remove();
  document.querySelector('[data-subetha-report=offer]')?.remove();
  waiting = false;
  const place = h('div', { class: 'report-offer' });
  offered = place;
  configured.then(() => { if (ready && offered === place) drawOffer(place); });
  return place;
}
connectReports({ note: recorder.step, beside });

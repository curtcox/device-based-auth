/**
 * Enrollment approval page, opened by a device (usually in a popup from the browser SDK, or a
 * link/QR code printed by the CLI). The signed enrollment ticket is the URL fragment, so it never
 * reaches server logs or Referer headers. Describing it is free and needs no sign-in; approving
 * or denying needs the account owner's session.
 */
import { api } from './api.js';
import { appApproval, readAppApproval } from './approve-app.js';
import { initAuth, renderSignIn, signedInLabel } from './auth.js';
import { h, $, replace, usd, money, date, relative, pretty, badge, notice, dl, field, describeKey } from './html.js';
import { validateGrants, describeGrant } from '/lib/verify/index.js';
import { preciseAreas, coarsenGrants, PRECISE_AREA_WARNING } from './places.js';
import { githubPagesOwner, matchesLinkedGithubLogin } from './github-pages.js';
import { labeled, checkLabel, withHelp, buttonHelp } from './help.js';
import { reverifyNotice } from './dashboard-reverify.js';

const ticket = location.hash.slice(1);
const root = $('#approve-root');
const signInArea = $('#approve-sign-in');
let info = null;

const UNITS = { minutes: 60, hours: 3600, days: 86400 };
const COARSEN_HELP = 'Replaces each small or precise area in the grants with a circle of at least 1 km that contains it, so sites cannot tell the exact place. The device then works anywhere in the larger circle. Use it unless the device must be held to the exact spot.';

function bestUnit(seconds) {
  if (seconds % 86400 === 0) return ['days', seconds / 86400];
  if (seconds % 3600 === 0) return ['hours', seconds / 3600];
  return ['minutes', Math.round(seconds / 60)];
}

/** Tell the page that opened us (the SDK listens for exactly this message). */
function tellOpener(status, result = {}) {
  if (!window.opener || !info?.return_origin) return false;
  try {
    window.opener.postMessage({ source: 'devicebasedauth', type: 'enrollment', status, credential: result.credential ?? null, cid: result.cid ?? null, enrollment_id: info.enrollment_id }, info.return_origin);
    return true;
  } catch { return false; }
}

function describe() {
  const catalog = new Map((info.audiences || []).flatMap(a => (a.actions || []).map(c => [c.action, c.description])));
  const [unit, amount] = bestUnit(info.lifetime_seconds);
  return h('div', { id: 'request-summary' },
    h('h2', {}, info.device?.name || 'Unnamed device', ' ', badge(info.status)),
    requestedBy(),
    dl([
      info.requested_account ? ['Requested DBA account', info.requested_account] : null,
      info.revocation_observers?.length ? ['Also notify on revocation', info.revocation_observers.join(', ')] : null,
      ['Kind', info.device?.kind || 'other'],
      ['Key', describeKey(info.device)],
      ['Key thumbprint', h('span', { class: 'mono small' }, info.jkt)],
      ['Lifetime', `${amount} ${unit} (renewable)`],
      ['Price', h('strong', { id: 'price' }, money(info.price_microdollars))],
      ['Request expires', `${date(info.expires_at, true)} (${relative(info.expires_at)})`],
      info.return_origin ? [info.requested_by ? 'Answer goes to' : 'Requested by', h('span', { class: 'mono' }, info.return_origin)] : null
    ]),
    h('h3', {}, 'For these sites'),
    info.audiences
      ? h('ul', {}, info.audiences.map(a => h('li', {}, h('strong', {}, a.name), a.first_party ? [' ', badge('active', 'first party')] : null, a.description ? ` — ${a.description}` : '')))
      : notice('error', `Unknown audience: ${info.unknown_audiences || info.aud.join(', ')}. Approving will fail until the site registers.`),
    h('h3', {}, 'It may'),
    h('ol', { class: 'english', id: 'grant-descriptions' }, info.grants.map((grant, i) => h('li', {},
      info.descriptions[i],
      h('ul', { class: 'small' }, grant.actions.map(action => h('li', {}, h('code', {}, action), catalog.get(action) ? ` — ${catalog.get(action)}` : action.endsWith(':*') ? ' — every action in this namespace' : '')))))),
    noSpendingLimit(info.grants),
    h('details', {}, h('summary', {}, 'Requested grants as JSON'), h('pre', { class: 'code' }, pretty(info.grants))));
}

/** Say it when nothing caps what the device may spend at the sites; a cap is in the description. */
function noSpendingLimit(grants) {
  const open = grants.map((g, i) => (g.limits?.spend_usd_per_month === undefined ? i + 1 : null)).filter(Boolean);
  if (!open.length) return null;
  const which = open.length === grants.length ? 'This request sets' : `Item ${open.join(', ')} above sets`;
  return h('p', { class: 'small', id: 'no-spending-limit' }, h('strong', {}, 'No monthly spending limit. '),
    `${which} none, so for any action that costs money only your balance at the site stops this device. To cap it, add limits.spend_usd_per_month to the grants below.`);
}

/**
 * A web page asking through the embeddable frame (spec/frame.md §8): its origin comes first, with
 * the price and who pays, and a warning when that origin serves many apps (*.github.io).
 */
function requestedBy() {
  if (!info.requested_by) return null;
  const ghOwner = githubPagesOwner(info.requested_by);
  return h('section', { id: 'requested-by', class: 'panel' },
    h('p', { class: 'small muted' }, 'Requested by the web page at'),
    h('p', { class: 'requested-origin' }, h('strong', { class: 'mono' }, info.requested_by)),
    ghOwner ? h('p', { id: 'github-pages-owner', class: 'small' }, 'github.io — GitHub user ', h('strong', {}, ghOwner), h('span', { id: 'github-pages-own' })) : null,
    h('p', {}, 'It asks for a credential bound to the requesting device key. Approve only if you trust the app at this origin. ',
      h('strong', {}, `Approving costs ${money(info.price_microdollars)}, paid from your devicebasedauth.org account`), ' (the account you sign in with below), and so does anything the grants allow it to spend.'),
    info.shared_origin ? notice('warn', h('p', { id: 'shared-origin-warning' }, h('strong', {}, 'Shared address. '),
      `Many different apps can be served from ${info.requested_by}. Every app on that address can use this device, not only the one you are looking at. Approve only if you trust them all, and keep the grants narrow.`)) : null);
}

/** When signed in and the requester is on *.github.io, note if it matches the approver's own linked GitHub login (GH5 §9.4). */
function markOwnGithubPages() {
  const ghOwner = githubPagesOwner(info?.requested_by);
  if (!ghOwner) return;
  api('/api/v1/identities').then(res => {
    const slot = $('#github-pages-own');
    if (slot && matchesLinkedGithubLogin(ghOwner, res?.items)) replace(slot, ' ', badge('active', 'your own GitHub Pages'));
  }).catch(() => {});
}

function approvalForm() {
  const [unit, amount] = bestUnit(info.lifetime_seconds);
  const grantsText = pretty(info.grants);
  const preview = h('ul', { class: 'english', id: 'edited-descriptions' });
  const problems = h('div', { class: 'problems', role: 'alert' });
  const privacy = h('div', { id: 'area-privacy' });
  const form = h('form', { class: 'stack panel', id: 'approve-form' },
    h('h3', {}, 'Your decision'),
    h('p', { class: 'small muted' }, 'Signed in as ', signedInLabel(), '. The credential is charged to this account.'),
    labeled('Device name', h('input', { name: 'device_name', value: info.device?.name || '', maxlength: 100 }),
      'Shown in your dashboard and written into the credential, so every site the device visits can read it: leave out anything private. Change it when the name the device gave is unclear; up to 100 characters.'),
    h('div', { class: 'row' },
      labeled('Lifetime', h('input', { name: 'lifetime', type: 'number', min: '1', step: '1', value: String(amount) }),
        'How long the credential lasts, from 5 minutes to 400 days. The device can renew it before then without asking you (each renewal is charged), so a shorter lifetime only means a device you stop using expires sooner. To stop it at once, revoke it.'),
      labeled('Unit', h('select', { name: 'unit' }, Object.keys(UNITS).map(u => h('option', { value: u, selected: u === unit }, u))),
        'Minutes, hours or days: the unit of the lifetime number beside it.')),
    h('details', {}, h('summary', {}, 'Edit the grants (narrow them, add limits)'),
      h('p', { class: 'hint' }, 'You can remove actions or add constraints such as time windows, places or a spend cap. The ', h('a', { href: '/tools/builder.html', target: '_blank', rel: 'noopener' }, 'grant builder'), ' writes them for you.'),
      labeled('Grants (JSON)', h('textarea', { name: 'grants', rows: 10, spellcheck: 'false', value: grantsText }),
        'What the credential will allow, as JSON: actions, resources and limits. Leave it unchanged to approve what the device asked for. The credential gets exactly what you write here, even more than the device asked for, so only take things away or add limits. A plain-words preview appears below as you type.'),
      problems, preview),
    appApproval(info),
    privacy,
    confirmSection(),
    h('p', { class: 'small muted' }, 'The credential is readable by every site it is shown to, including the device name and any places in its grants.'),
    decisionButtons());
  const out = h('div', { id: 'approve-result' });
  const readGrants = () => {
    const text = form.elements.grants.value;
    if (text.trim() === grantsText.trim()) { replace(problems); replace(preview); return { grants: undefined }; }
    let grants;
    try { grants = JSON.parse(text); } catch { replace(problems, 'The grants are not valid JSON.'); replace(preview); return { error: true }; }
    const found = validateGrants(grants);
    replace(problems, found.length ? h('ul', {}, found.map(p => h('li', {}, p))) : null);
    replace(preview, found.length ? null : grants.map(g => h('li', {}, describeGrant(g))));
    return found.length ? { error: true } : { grants };
  };
  // Warn about circles small or precise enough to reveal a home or office, and offer coarser ones.
  const checkPlaces = () => {
    let grants; try { grants = JSON.parse(form.elements.grants.value); } catch { grants = null; }
    if (!preciseAreas(grants).length) { replace(privacy); return; }
    replace(privacy, notice('warn', h('p', {}, PRECISE_AREA_WARNING),
      withHelp(h('button', { type: 'button', class: 'secondary small', id: 'coarsen-areas', onclick: () => {
        form.elements.grants.value = pretty(coarsenGrants(grants));
        form.querySelector('details').open = true;
        readGrants(); checkPlaces();
      } }, 'Use coarse areas (about 1 km)'), COARSEN_HELP)));
  };
  form.elements.grants.addEventListener('input', () => { readGrants(); checkPlaces(); });
  checkPlaces();
  const finish = (status, result) => {
    const told = tellOpener(status, result);
    replace(root, describeOutcome(status, result, told));
  };
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const { grants, error } = readGrants();
    if (error) return;
    const lifetime = Math.round(Number(field(form, 'lifetime')) * UNITS[field(form, 'unit')]);
    const body = { request: ticket };
    const name = field(form, 'device_name');
    if (name && name !== info.device?.name) body.device_name = name;
    if (grants) body.grants = grants;
    if (lifetime !== info.lifetime_seconds) body.lifetime_seconds = lifetime;
    const confirm = readConfirm(form);
    if (confirm) body.confirm = confirm;
    try { Object.assign(body, readAppApproval(form, info, grants)); } catch (error) { replace(out, notice('error', error.message)); return; }
    for (const b of form.querySelectorAll('button')) b.disabled = true;
    try { finish('approved', await api('/api/v1/enrollments/approve', { method: 'POST', body })); }
    catch (err) { replace(out, failure(err, () => form.requestSubmit())); for (const b of form.querySelectorAll('button')) b.disabled = false; }
  });
  form.querySelector('#deny-button').addEventListener('click', async () => {
    for (const b of form.querySelectorAll('button')) b.disabled = true;
    try { finish('denied', await api('/api/v1/enrollments/deny', { method: 'POST', body: { request: ticket } })); }
    catch (err) { replace(out, failure(err)); for (const b of form.querySelectorAll('button')) b.disabled = false; }
  });
  return [form, out];
}

/** Approve and Deny, each with what pressing it does. */
function decisionButtons() {
  const approve = h('button', { type: 'submit', name: 'decision', value: 'approve', id: 'approve-button' }, `Approve for ${usd(info.price_microdollars)}`);
  const deny = h('button', { type: 'button', class: 'secondary', id: 'deny-button' }, 'Deny');
  return [h('div', { class: 'actions' }, approve, deny), buttonHelp([
    [approve, `Issues the credential with everything shown above, including your changes, and charges ${money(info.price_microdollars)} to the signed-in account${info.manifest ? ' (this includes the first budget check; later checks are charged as they run)' : ''}. The device can then act on the listed sites until the credential expires, and renew it without asking you. To stop it later, revoke it on your dashboard's Credentials page.`],
    [deny, 'Refuses the request: no credential is issued and nothing is charged. The device is told, and must send a new request to ask again. Deny anything you did not start or do not recognize.']])];
}

/**
 * "Require periodic confirmation" (done/additional_gates.md §3.4): the owner may decide that this
 * device works only while one of their gates confirms it every so often. The gates are loaded
 * from the account; nothing is added unless the box is ticked.
 */
function confirmSection() {
  const select = h('select', { name: 'confirm_gate', id: 'confirm-gate', disabled: true }, h('option', { value: '' }, 'Loading your gates…'));
  const section = h('details', { id: 'confirm-section' }, h('summary', {}, 'Require periodic confirmation (optional)'),
    h('p', { class: 'hint' }, 'The device then works only while one of your gates has confirmed it recently: it asks, the gate approves, and sites check the confirmation, even offline. Each confirmation is charged to this account (see ', h('a', { href: '/pricing.html', target: '_blank', rel: 'noopener' }, 'Pricing'), '). Set up gates on the ', h('a', { href: '/app.html#gates', target: '_blank', rel: 'noopener' }, 'Gates page'), '.'),
    checkLabel(h('input', { type: 'checkbox', name: 'confirm_on', id: 'confirm-on' }), ' Require confirmation',
      'Tick to add this requirement; unticked, nothing in this section applies. Once ticked, sites refuse the device whenever it has not been confirmed within the interval below, and it cannot renew its credential until it is.'),
    labeled('Confirmed by', select, 'The gate asked to approve each time the device asks to be confirmed: one you set up on the Gates page, such as another device, an authenticator app or a security key.'),
    h('div', { class: 'row' },
      labeled('Every (hours)', h('input', { name: 'confirm_every', type: 'number', min: '1', max: '168', step: '1', value: '24' }),
        'How long each confirmation lasts, 1 to 168 hours (a week). Shorter stops a lost device sooner, but the gate is asked more often, and each confirmation is charged.'),
      labeled('Time to answer (minutes)', h('input', { name: 'confirm_timeout', type: 'number', min: '1', max: '60', step: '1', value: '5' }),
        'How long the gate has to answer each time, 1 to 60 minutes, before the choice beside it applies.'),
      labeled('If nobody answers', h('select', { name: 'confirm_on_timeout' }, h('option', { value: 'deny' }, 'refuse'), h('option', { value: 'allow' }, 'confirm anyway')),
        'Refuse keeps the device unconfirmed until the gate approves. Confirm anyway lets it carry on when nobody answers: convenient, but a lost device then keeps working unless someone denies in time.')));
  api('/api/v1/gates').then(({ items }) => {
    const usable = items.filter(g => (g.state ?? 'active') === 'active');
    replace(select, usable.map(g => h('option', { value: g.id }, `${g.label} (${g.kind})`)));
    select.disabled = false;
  }, () => { replace(select, h('option', { value: '' }, 'Could not load your gates')); });
  return section;
}

/** The confirm block from the form, or null when not asked for. */
function readConfirm(form) {
  if (!form.elements.confirm_on?.checked || !field(form, 'confirm_gate')) return null;
  const hours = Math.min(168, Math.max(1, Math.round(Number(field(form, 'confirm_every')) || 24)));
  const minutes = Math.min(60, Math.max(1, Math.round(Number(field(form, 'confirm_timeout')) || 5)));
  return { gates: [{ any: [field(form, 'confirm_gate')], timeout_s: minutes * 60, on_timeout: field(form, 'confirm_on_timeout') }], every_s: hours * 3600 };
}

/** @param {() => void} [retry] repeats the refused decision once the owner has confirmed it is them */
function failure(error, retry) {
  if (error.code === 'reverification_required' && retry) {
    return reverifyNotice({ what: 'This device asks for permissions on devicebasedauth.org itself, so approving it needs a sign-in or confirmation from the last 10 minutes.', retry });
  }
  if (error.status === 402) {
    return notice('error', h('p', {}, h('strong', {}, 'Insufficient balance. '), `Approving costs ${money(error.details?.price_microdollars ?? info.price_microdollars)}`,
      error.details?.needed_microdollars ? `; you need ${money(error.details.needed_microdollars)} more` : '', '.'),
    h('p', {}, h('a', { href: '/app.html#account', target: '_blank', rel: 'noopener', id: 'add-credit' }, 'Add credit on your Account page'), ', then approve again. This request stays open until it expires.'));
  }
  if (error.status === 409) return notice('warn', h('strong', {}, 'Already decided. '), `${error.message}.`);
  if (error.status === 401) return notice('error', `${error.message}. Sign in again and retry.`);
  return notice('error', error.message, error.code ? h('span', { class: 'muted small' }, ` (${error.code})`) : null);
}

function describeOutcome(status, result, told) {
  if (status === 'approved') {
    return notice('success', h('h2', {}, 'Approved'),
      h('p', {}, told ? 'The device has its credential. You can close this window.' : 'Approved — the device will pick up its credential.'),
      h('p', { class: 'small' }, `Charged ${money(result.cost_microdollars ?? 0)}. `, h('a', { href: `/app.html#credential/${encodeURIComponent(result.cid)}` }, `View ${result.cid} in your dashboard`), '.'),
      told ? closeButton() : null);
  }
  return notice('warn', h('h2', {}, 'Denied'), h('p', {}, told ? 'The device was told. You can close this window.' : 'Denied. The device will not get a credential.'),
    told ? closeButton() : null);
}

/** The opener already has the answer, so the popup can go. */
const closeButton = () => withHelp(h('button', { type: 'button', class: 'secondary', onclick: () => window.close() }, 'Close window'),
  'Closes this window. The page that opened it already has the answer; nothing more is needed here.');

async function boot() {
  if (!ticket) { replace(root, notice('error', 'This page needs an enrollment request. Open the link the device showed you.')); return; }
  const [{ mode }, described] = await Promise.all([initAuth(), api('/api/v1/enrollments/describe', { method: 'POST', body: { request: ticket }, auth: false }).catch(error => ({ error }))]);
  if (described.error) {
    replace(root, notice('error', described.error.code === 'invalid_enrollment' ? 'This enrollment request is invalid or has expired. Ask the device to start again.' : described.error.message));
    return;
  }
  info = described;
  const summary = describe();
  if (info.status !== 'pending') {
    replace(root, summary, notice('warn', `This request was already ${info.status}. Nothing more to do here.`));
    return;
  }
  // Signed out, the sign-in panel says what this page is for, so the page's own intro waits.
  const intro = $('#approve-intro');
  const showForm = () => { replace(signInArea); intro.hidden = false; replace(root, summary, approvalForm()); markOwnGithubPages(); };
  if (mode) showForm();
  else {
    intro.hidden = true;
    replace(root, summary);
    await renderSignIn(signInArea, { title: 'Sign in to approve', intro: 'A device is asking for the credential described above. Sign in to the account that should own it and pay for it, then approve or deny it. This request stays open while you do.', onSignedIn: showForm });
  }
}

boot().catch(error => replace(root, notice('error', error.message)));

/**
 * Dashboard pages for what the account has issued: credentials (list, export, detail). Devices and
 * the panic button that revokes everything at once are in dashboard-devices.js.
 */
import { api } from './api.js';
import { appGroups, appBudgetPanel } from './dashboard-apps.js';
import { currentDevice } from './auth.js';
import { h, replace, date, relative, duration, jsonBlock, copyButton, badge, notice, table, dl, field, describeKey } from './html.js';
import { inspectCredential, evaluateGrants } from '/lib/verify/index.js';
import { credentialsCsv, credentialsJson } from './export.js';
import { state, enc, flash, confirmButton, render, flashError } from './dashboard.js';
import { pageIntro, labeled, withHelp, buttonHelp, hint, describe } from './help.js';
import { errorText } from './errors.js';

// The list filter outlives navigation, so returning to the list keeps it.
const credentialFilter = { status: '', audience: '' };

// ---------------------------------------------------------------------------------------------
// Credentials

function credentialRows(items) {
  return items.map(c => [
    h('a', { href: `#credential/${enc(c.cid)}`, class: 'cred-link' }, c.device?.name || 'Unnamed device'),
    c.aud.join(', '),
    badge(c.state),
    h('span', { title: date(c.exp, true) }, c.state === 'revoked' ? date(c.revoked_at) : `${date(c.exp, true)} (${relative(c.exp)})`),
    h('span', { class: 'mono small' }, c.cid)
  ]);
}

/** Every credential matching the filter, page by page (up to 50 pages of 200). */
async function allCredentials(query) {
  const items = []; let cursor = null;
  for (let page = 0; page < 50; page++) {
    const params = new URLSearchParams({ ...Object.fromEntries(query), ...(cursor ? { cursor } : {}) });
    const data = await api(`/api/v1/credentials${params.size ? `?${params}` : ''}`);
    items.push(...data.items); cursor = data.next_cursor;
    if (!cursor) break;
  }
  return items;
}

/** Save text as a file in the browser's downloads. */
function download(name, type, text) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = h('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportButtons(query) {
  const stamp = () => new Date().toISOString().slice(0, 10);
  const run = format => async event => {
    const button = event.currentTarget; button.disabled = true;
    try {
      const items = await allCredentials(query);
      if (format === 'csv') download(`credentials-${stamp()}.csv`, 'text/csv;charset=utf-8', credentialsCsv(items));
      else download(`credentials-${stamp()}.json`, 'application/json', credentialsJson(items, { account: state.accountInfo?.account, filter: Object.fromEntries(query) }));
    } catch (error) { flash('error', ...errorText(error, 'Export failed: ')); }
    finally { button.disabled = false; }
  };
  const csv = h('button', { type: 'button', class: 'secondary small', onclick: run('csv') }, 'Export CSV');
  const json = h('button', { type: 'button', class: 'secondary small', onclick: run('json') }, 'Export JSON');
  return [h('div', { class: 'actions' }, csv, json),
    buttonHelp([
      [csv, 'Downloads every credential matching the filter (not only those shown) as a spreadsheet: device, audiences, actions, state and dates. Use it for an audit or to keep your own records.'],
      [json, 'Downloads the same records as JSON, as the API returns them, for scripts and other tools. Neither export holds private keys or signed credentials, so the files cannot be used to sign in.']])];
}

/** Page #credentials: filterable list of issued credentials with CSV/JSON export. */
export async function credentials() {
  const query = new URLSearchParams(Object.entries(credentialFilter).filter(([, v]) => v));
  const data = await api(`/api/v1/credentials${query.size ? `?${query}` : ''}`);
  const headers = ['Device', 'Audiences', 'State', 'Expires / revoked', 'Credential id'];
  const body = h('div', { id: 'credential-list' });
  const filter = h('form', { class: 'row', id: 'credential-filter' },
    labeled('State', h('select', { name: 'status' }, ['', 'active', 'expired', 'revoked'].map(s => h('option', { value: s, selected: s === credentialFilter.status }, s || 'Any'))),
      'Active credentials work now; expired ones ran past their end date; revoked ones you stopped.'),
    labeled('Audience', h('input', { name: 'audience', value: credentialFilter.audience, placeholder: 'e.g. hashbin.org' }),
      'The site a credential is for. Enter one to see only what can act on that site.'),
    h('div', {}, withHelp(h('button', { type: 'submit', class: 'secondary' }, 'Filter'), 'Shows only credentials matching both. Exports follow the filter.')));
  filter.addEventListener('submit', event => {
    event.preventDefault();
    credentialFilter.status = field(filter, 'status'); credentialFilter.audience = field(filter, 'audience');
    render();
  });
  if (!data.items.length) replace(body, h('p', { class: 'muted' }, 'No credentials yet. Enroll a device with the browser SDK or the CLI, or ', h('a', { href: '#issue' }, 'issue one'), '.'));
  else {
    const t = table(headers, credentialRows(data.items));
    replace(body, t);
    let cursor = data.next_cursor;
    if (cursor) {
      const more = h('button', { type: 'button', class: 'secondary' }, 'Load more');
      const moreHelp = withHelp(more, 'The list shows 50 credentials at a time. Adds the next 50 below.');
      more.addEventListener('click', async () => {
        const next = await api(`/api/v1/credentials?${new URLSearchParams({ ...Object.fromEntries(query), cursor })}`);
        const tbody = t.querySelector('tbody');
        for (const cells of credentialRows(next.items)) tbody.append(h('tr', {}, cells.map((cell, i) => h('td', { 'data-label': headers[i] }, cell))));
        cursor = next.next_cursor; if (!cursor) moreHelp.remove();
      });
      body.append(moreHelp);
    }
  }
  return [h('h1', {}, 'Credentials'), pageIntro({
    what: 'Every credential this account issued. Select one to read what it allows, see its history, or revoke it.',
    why: 'A credential is a signed list of what one device may do, on which sites, until when. Come here to check what a device can do, to find one you no longer recognize, or to stop one that is lost or no longer needed.',
    more: [
      h('p', {}, 'Sites check a credential themselves, so it works without devicebasedauth.org being online. Revoking one puts it on a public status list that sites read, so it stops working everywhere within about a minute.'),
      h('p', {}, 'Credentials expire on their own. Devices renew them before then, and you are charged for each issue and renewal (see ', h('a', { href: '/pricing.html' }, 'pricing'), '). Read more in ', h('a', { href: '/docs/concepts/credential.html' }, 'Credential'), ' and ', h('a', { href: '/docs/concepts/revocation.html' }, 'Revocation'), '.')
    ]
  }), filter, appGroups(data.items, { confirmButton, flash, render }), data.items.length ? exportButtons(query) : null, body];
}

const EVENT_LABELS = { issued: 'Issued', renewed: 'Renewed', rotated: 'Rotated to a new key', recovered: 'Renewed after an issuer key was withdrawn (free)', revoked: 'Revoked' };

/** What a service record is for, by purpose (the first sentence is what tests look for). */
const SERVICE_RECORDS = {
  'joined-view': 'This is a read-only service record. It has no device key or exported credential. devicebasedauth.org mints five-minute balance-read tokens from it; revoking it stops balance sharing.',
  events: 'This is a site-events service record. It has no device key or exported credential. devicebasedauth.org mints five-minute tokens from it that publish to one subetha topic for the sites you chose; revoking it stops site events.',
  connector: 'This is the connection record of an AI client or agent key. It has no device key or exported credential. devicebasedauth.org gives the client short-lived tokens for the sites listed here; revoking it cuts the client off from all of them and cancels its subscriptions and tasks.',
  'workload-bearer': 'This is the bearer form of a workload trust policy. It has no device key or exported credential. Bearer tokens exchanged under the policy carry its status bit, so revoking it stops all of them.'
};
const SERVICE_REVOKE = {
  'joined-view': 'Stops balance sharing: devicebasedauth.org can no longer read your balances at the linked sites, and app budget checks that rely on it pause. Turn sharing on again on the Sites page to make a new record.',
  events: 'Stops site events: the sites you chose can no longer publish to your subetha topic. Turn them on again on the Sites page to make a new record.',
  connector: 'Cuts this AI client or agent key off from every site listed here: its tokens stop working and its subscriptions and tasks are cancelled. To use it again, connect it again (or create a new agent key).',
  'workload-bearer': 'Stops every bearer token exchanged under its trust policy, on every site listed here.'
};

const historyTable = cred => table(['When', 'Event', 'Detail'], (cred.events || []).slice().reverse().map(e => [date(e.at), EVENT_LABELS[e.type] || e.type, e.reason || e.source || e.jti || '']));

/** The Revoke button of a credential page, with its consequences spelled out. */
function revokeArea(cred, cid, name) {
  if (cred.state === 'revoked') return notice('error', `Revoked ${date(cred.revoked_at)}${cred.revoked_reason ? ` — ${cred.revoked_reason}` : ''}.`);
  const mine = currentDevice()?.payload?.cid === cid;
  const what = cred.kind === 'service'
    ? SERVICE_REVOKE[cred.purpose] || 'Stops whatever uses this service record.'
    : 'Stops this credential everywhere: online checks refuse it at once, and sites that read the status list within about a minute. Credentials it delegated are revoked with it. Use it when the device is lost, compromised or no longer needed.';
  const help = [what, mine ? ' This is the credential this browser signs in with, so revoking it signs you out here.' : '',
    cred.kind === 'service' ? ' Free, and it cannot be undone.' : ' Free, and it cannot be undone: to give the device access again, it must enroll and be approved again (a new charge).'];
  return h('div', { class: 'actions', id: 'revoke-area' }, confirmButton('Revoke', `Revoke “${name}”? It stops working everywhere within about a minute. This cannot be undone.`, async () => {
    const result = await api(`/api/v1/credentials/${enc(cid)}`, { method: 'DELETE' });
    flash('success', `Revoked ${result.count} credential${result.count === 1 ? '' : 's'}: ${result.revoked.join(', ')}.`);
    await render();
  }, { confirmLabel: 'Yes, revoke it', help }));
}

/** Page #credential/{cid} for a service record: what it is, what it allows, its history. */
function servicePage(cred, name, revoke) {
  return [
    h('p', {}, h('a', { href: '#credentials' }, '← All credentials'), ' · ', h('a', { href: '#sites' }, 'Manage balance sharing')),
    h('h1', {}, name, ' ', badge(cred.state)),
    pageIntro({
      what: 'A service record: a credential devicebasedauth.org holds for you to run a feature, rather than one a device holds. Read what it allows and its history, or revoke it to stop the feature.',
      why: 'Come here to check what a feature you turned on can do, or to switch it off from the credential side.',
      more: h('p', {}, 'Service records are listed with your credentials so one Revoke, or Revoke everything, covers them too. Read more in ', h('a', { href: '/docs/concepts/service-credential.html' }, 'Service credential'), '.')
    }),
    notice('info', SERVICE_RECORDS[cred.purpose] || 'This is a service record. It has no device key or exported credential.'),
    dl([['Credential id', cred.cid], ['Purpose', cred.purpose], ['Audiences', cred.aud.join(', ')], ['Expires', date(cred.exp, true)], ['Status list', `${cred.status.uri} #${cred.status.idx}`]]),
    revoke, h('h2', {}, 'What it allows'),
    h('ul', { class: 'english', id: 'grant-descriptions' }, (cred.descriptions || []).map(text => h('li', {}, text))),
    h('h2', {}, 'History'), historyTable(cred)
  ];
}

/** Periodic confirmation (task B7): when it was last confirmed, and "stop trusting now". */
function confirmationArea(cred, cid, name) {
  if (!cred.confirm || cred.state !== 'active') return null;
  const confirmedUntil = cred.confirmed_until ? cred.confirmed_until / 1000 : 0;
  return h('div', { class: 'panel', id: 'confirmation-area' },
    h('p', {}, h('strong', {}, 'Periodic confirmation: '), `every ${duration(cred.confirm.every_s)}, by ${cred.confirm.gates.map(e => e.any.join(' or ')).join(', then ')}. `,
      confirmedUntil > Date.now() / 1000 ? `Confirmed until ${date(confirmedUntil, true)} (${relative(confirmedUntil)})${cred.confirmed_by_timeout ? ', by timeout' : ''}.` : 'Not confirmed now: sites refuse it until its gates confirm it again.'),
    confirmedUntil > Date.now() / 1000
      ? h('div', { class: 'actions' }, confirmButton('Stop trusting now', `Stop trusting “${name}” until its gates confirm it again? Online checks refuse it at once; offline verifiers accept its last confirmation until ${date(confirmedUntil, true)}. Revoke it to stop those too.`, async () => {
        await api(`/api/v1/credentials/${enc(cid)}/unconfirm`, { method: 'POST', body: {} });
        flash('success', `Stopped trusting ${cid} until it is confirmed again.`);
        await render();
      }, { confirmLabel: 'Yes, stop trusting it', help: `Sites that check online refuse this credential until its gates confirm it again; sites that verify offline keep accepting its last confirmation until ${date(confirmedUntil, true)}. Use it when you doubt the device but may want it back; revoke it to stop it for good. Free.` }))
      : null);
}

/** The "Check now" form, which evaluates the grants in this browser. */
function checkArea(cred) {
  const checkHelp = hint('Check now evaluates the grants here in your browser with the same evaluator verifiers use (offline: no location, no usage counters). Nothing is sent or charged.');
  const check = h('form', { class: 'row', id: 'check-action' },
    labeled('Action', h('input', { name: 'action', placeholder: cred.grants[0]?.actions?.[0] || 'ns:verb', required: true }),
      'An action as sites name it, like hashbin:content:write. Type one to see whether this credential allows it.'),
    labeled('Resource (optional)', h('input', { name: 'resource' }),
      'What the action is on, like a file path or job name, for grants limited to some resources. Leave empty to check the action alone.'),
    h('div', { class: 'shrink' }, describe(h('button', { type: 'submit', class: 'secondary' }, 'Check now'), checkHelp)));
  const checkResult = h('div', {});
  check.addEventListener('submit', event => {
    event.preventDefault();
    const result = evaluateGrants(cred.grants, { now: Math.floor(Date.now() / 1000), action: field(check, 'action'), resource: field(check, 'resource') || undefined, online: false, attestation: cred.device?.attestation });
    replace(checkResult, h('p', {}, h('span', { class: `verdict ${result.allow ? 'allow' : 'deny'}` }, result.allow ? 'Allowed' : 'Denied'), ' ',
      h('span', { class: 'muted small' }, result.allow ? `by grant ${result.grant_index + 1}` : result.reasons.map((r, i) => `grant ${i + 1}: ${r.join(', ')}`).join('; ')),
      cred.state !== 'active' ? h('span', { class: 'muted small' }, ` — but the credential is ${cred.state}.`) : null));
  });
  return { check, checkResult, checkHelp };
}

/** Links that open the credential in the playground and the inspector. */
function openInTools(jws) {
  const toPlayground = h('a', { href: '/tools/playground.html', class: 'button secondary small' }, 'Open in the policy playground');
  toPlayground.addEventListener('click', () => { try { sessionStorage.setItem('dba-playground-credential', jws); } catch { /* ignore */ } });
  const toInspector = h('a', { href: '/tools/inspector.html', class: 'button secondary small' }, 'Open in the inspector');
  toInspector.addEventListener('click', () => { try { sessionStorage.setItem('dba-inspector-credential', jws); } catch { /* ignore */ } });
  return h('div', { class: 'actions' }, withHelp(toPlayground, 'Opens this credential in the playground, to try actions, places and times against its grants.'),
    withHelp(toInspector, 'Opens it in the inspector, which checks its signature and shows every claim.'));
}

/** The credential's fields, as a dl. */
function credentialDetails(cred, decoded) {
  return dl([
    ['Credential id', h('span', { class: 'mono' }, cred.cid)],
    ['Version', `${cred.version ?? 1} (${cred.jti})`],
    ['Device', [cred.device?.name || '—', h('span', { class: 'muted small' }, ` · ${cred.device?.kind || 'other'} · key: ${describeKey(cred.device)}`)]],
    ['Device id', h('a', { href: '#devices', class: 'mono' }, cred.device_id)],
    ['Key thumbprint', h('span', { class: 'mono small' }, cred.jkt)],
    cred.dk ? ['Device key id', h('span', { class: 'mono small', id: 'credential-dk' }, cred.dk)] : null,
    cred.home ? ['Home account', `${cred.home.name ?? 'Unnamed device'} of account ${cred.home.acct} (linked by the device)`] : null,
    ['Audiences', cred.aud.join(', ')],
    ['Issued', `${date(cred.iat, true)} (${cred.source || 'unknown'})`],
    ['Expires', `${date(cred.exp, true)} (${relative(cred.exp)})`],
    ['Lifetime', duration(cred.lifetime)],
    cred.parent_cid ? ['Delegated by', h('a', { href: `#credential/${enc(cred.parent_cid)}`, class: 'mono' }, cred.parent_cid)] : null,
    ['Status list', h('span', { class: 'mono small' }, `${decoded?.payload?.status?.status_list?.uri ?? ''} #${cred.status?.idx ?? '?'}`)]
    ]);
}

/** Online decisions sites asked for about this credential in the last 90 days. */
function decisionsTable(decisions) {
  return decisions.items.length
    ? table(['When', 'Audience', 'Action', 'Resource', 'Country', 'Result'], decisions.items.map(d => [date(d.at), d.audience, h('span', { class: 'mono' }, d.action), d.resource ?? '—', d.country ?? '—', [badge(d.allow ? 'allow' : 'deny'), h('span', { class: 'muted small' }, ` ${d.code}`)]]))
    : h('p', { class: 'muted' }, 'No online decisions in the last 90 days. Offline verification is never reported back here.');
}

/** Page #credential/{cid}: one credential, its grants, decisions, confirmation and revoke. */
export async function credential(cid) {
  const [cred, decisions] = await Promise.all([
    api(`/api/v1/credentials/${enc(cid)}`),
    api(`/api/v1/credentials/${enc(cid)}/decisions`).catch(() => ({ items: [] }))
  ]);
  let decoded = null;
  try { decoded = inspectCredential(cred.jws); } catch { decoded = null; }
  const name = cred.device?.name || 'Unnamed device';
  const revoke = revokeArea(cred, cid, name);

  if (cred.kind === 'service') return servicePage(cred, name, revoke);

  const confirmation = confirmationArea(cred, cid, name);
  const { check, checkResult, checkHelp } = checkArea(cred);
  const copy = copyButton('Copy credential', () => cred.jws, { id: 'copy-jws' });

  return [
    h('p', {}, h('a', { href: '#credentials' }, '← All credentials')),
    h('h1', {}, name, ' ', badge(cred.state)),
    pageIntro({
      what: 'One credential: what it lets its device do, at which sites, until when, and what has happened to it. You can test an action against it, copy it, or revoke it.',
      why: 'Come here to check exactly what a device may do, to see whether sites have been asking about it, or to stop it.',
      more: [
        'Version goes up each time the device renews it or moves to a new key. The key thumbprint identifies the device key it is bound to: the credential is useless without that key. The device key id names the device through key changes and in every account; use it in home rules. The status list is the public list where its revocation is published.',
        'Online decisions are the checks sites asked devicebasedauth.org to make for it in the last 90 days. Sites that verify it offline never report here.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/concepts/credential.html' }, 'Credential'), ', ', h('a', { href: '/docs/concepts/renewal.html' }, 'Renewal'), ', ', h('a', { href: '/docs/concepts/confirmation.html' }, 'Confirmation'), ' and ', h('a', { href: '/docs/concepts/revocation.html' }, 'Revocation'), '.')
      ]
    }),
    appBudgetPanel(cred, { flashError, render, checkPrice: state.config.prices.app_budget_check }),
    credentialDetails(cred, decoded),
    revoke,
    confirmation,
    h('h2', {}, 'What it allows'),
    h('ul', { class: 'english', id: 'grant-descriptions' }, (cred.descriptions || []).map(text => h('li', {}, text))),
    h('details', {}, h('summary', {}, 'Grants as JSON'), jsonBlock(cred.grants)),
    h('h3', {}, 'What can this device do right now?'),
    h('p', { class: 'muted small' }, checkHelp),
    check, checkResult,
    openInTools(cred.jws),
    h('h2', {}, 'The credential'),
    h('p', { class: 'muted small' }, 'Credentials are not secret — they are useless without the device\'s private key — but they do show device names and places to every site they are presented to.'),
    h('div', { class: 'actions' }, withHelp(copy, 'Copies the signed credential text, to install on its device by hand or to inspect elsewhere. Anyone who reads it sees the device name and what it allows.')),
    h('pre', { class: 'code wrap', id: 'raw-jws' }, cred.jws),
    decoded ? [h('h3', {}, 'Decoded header'), jsonBlock(decoded.header), h('h3', {}, 'Decoded payload'), jsonBlock(decoded.payload, { id: 'decoded-payload' })] : notice('warn', 'The stored credential could not be decoded.'),
    h('h2', {}, 'History'),
    historyTable(cred),
    h('h2', {}, 'Online decisions'),
    decisionsTable(decisions)
  ];
}

// Devices and the panic button live in dashboard-devices.js; app.js imports them from here.
export { devices, panic } from './dashboard-devices.js';

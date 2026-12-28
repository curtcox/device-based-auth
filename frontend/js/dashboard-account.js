/**
 * Dashboard pages for the account itself: balance and deposits, budget limits, security notices
 * (Web Push) and emails, and the transaction and audit trail.
 */
import { rememberedSection } from './remembered-panel.js';
import { confirmationSection } from './readiness.js';
import { api } from './api.js';
import { signedInLabel, currentDevice } from './auth.js';
import { h, replace, usd, money, num, date, badge, notice, table, dl, field } from './html.js';
import { state, view, enc, flash, errorBox, confirmButton, busy, refreshStrip, render, reveal } from './dashboard.js';
import { emailSection, recoverySection } from './dashboard-recovery.js';
import { signInSection } from './dashboard-sign-ins.js';
import { identitiesSection } from './dashboard-identities.js';
import { issuersSection } from './dashboard-issuers.js';
import { pageIntro, labeled, checkLabel, withHelp, hint } from './help.js';
import { exportSection } from './dashboard-export.js';
import { deviceName } from './device-name.js';
import { store } from './storage.js';
import { unb64u } from '/lib/verify/index.js';

// ---------------------------------------------------------------------------------------------
// Account

/** Budget guards (GET/PATCH /api/v1/account/settings). */
function settingsForm(settings) {
  const cap = settings.max_renewals_per_credential_per_month;
  // Nothing to refuse where Claude Linked billing is not offered, but a choice already made can be taken back.
  const zdr = settings.require_zdr || state.config.model_payers.includes('linked')
    ? checkLabel(h('input', { type: 'checkbox', name: 'require_zdr', checked: Boolean(settings.require_zdr) }), 'Require ZDR/HIPAA (refuse Claude Linked billing; require my own Anthropic workload link)',
      'Tick it if your Claude calls must stay in your own Anthropic organization: Claude Linked billing, which runs them in devicebasedauth.org\'s organization, is then refused. Turning it off needs a recent sign-in.') : null;
  const form = h('form', { class: 'stack', id: 'settings-form' },
    h('div', { class: 'row' },
      labeled('Credentials issued per day (UTC)', h('input', { name: 'issues', type: 'number', min: 1, max: 100000, step: 1, required: true, value: String(settings.max_issues_per_day) }),
        'The most credentials this account may issue in a day, counted in UTC, from 1 to 100,000. Lower it to limit what a leaked key or session could spend.'),
      labeled('Renewals per credential per month', h('input', { name: 'renewals', type: 'number', min: 1, max: 100000, step: 1, value: cap === null ? '' : String(cap) }),
        'The most times one credential may renew in a month. Empty for no cap.')),
    zdr,
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save limits'),
      'Saves everything in this form. Lowering a limit works at once; raising or removing one needs a recent sign-in and sends a security notice.')));
  const out = h('div', {});
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      const renewals = field(form, 'renewals');
      const strict = form.querySelector('input[name="require_zdr"]');
      try {
        await api('/api/v1/account/settings', { method: 'PATCH', body: { max_issues_per_day: Number(field(form, 'issues')), max_renewals_per_credential_per_month: renewals === '' ? null : Number(renewals), ...(strict ? { require_zdr: strict.checked } : {}) } });
        reveal(out, notice('success', 'Saved.'));
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [h('p', { class: 'muted' }, 'Limits on what this account can spend if a session, API key or device misbehaves. Issuing beyond the daily limit and renewing beyond the monthly cap are refused (HTTP 429) without charge. Changes are recorded in the audit trail.'), form, out];
}

// ---------------------------------------------------------------------------------------------
// Security notices (Web Push, master plan §10)

const PUSH_ID = 'dba.push.subscription';
const pushSupported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

/** Subscribe this browser and register it with the account. */
async function enablePush(name) {
  if (await Notification.requestPermission() !== 'granted') throw new Error('Notifications are blocked for this site in the browser settings.');
  const registration = await navigator.serviceWorker.register('/sw.js');
  await navigator.serviceWorker.ready;
  const subscription = await registration.pushManager.getSubscription() || await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: unb64u(state.config.push_public_key) });
  const added = await api('/api/v1/push-subscriptions', { method: 'POST', body: { subscription: subscription.toJSON(), name } });
  store()?.setItem(PUSH_ID, added.id);
  return added;
}

async function disablePush(item) {
  await api(`/api/v1/push-subscriptions/${enc(item.id)}`, { method: 'DELETE' });
  if (store()?.getItem(PUSH_ID) === item.id) {
    store()?.removeItem(PUSH_ID);
    try { await (await (await navigator.serviceWorker.getRegistration('/'))?.pushManager.getSubscription())?.unsubscribe(); } catch { /* already gone */ }
  }
}

function pushSection(subscriptions) {
  const intro = h('p', { class: 'muted' }, 'Get a notification in this browser when a credential, API key or enrollment token is issued on your account, so a stolen sign-in cannot add devices unnoticed. Credentials that can act on your account, API keys and enrollment tokens are announced at once; other issuances at most once an hour, with a count. Free, up to 5 browsers.');
  if (!state.config.push_public_key) return [intro, h('p', { class: 'muted' }, 'Security notices are not configured on this server.')];
  const mine = store()?.getItem(PUSH_ID);
  const out = h('div', { id: 'push-result' });
  const offHelp = hint(h('strong', {}, 'Turn off'), ': that browser stops getting security notices. Every subscribed browser is told, so notices cannot be silenced unnoticed. Turn it on again from that browser. ',
    'Revoking a device stops its notices too, and tells every browser the same way. One “not tied to a device” was added without a device credential and goes on until you turn it off; to tie it, sign in there with its device and choose Notify this browser again.');
  const rows = (subscriptions?.items || []).map(s => [
    [h('strong', {}, s.name), s.id === mine ? [' ', badge('active', 'this browser')] : null, h('div', { class: 'muted small' }, s.device_id ? 'Stops if its device is revoked' : 'Not tied to a device')], h('span', { class: 'mono small' }, s.push_service), date(s.created_at),
    confirmButton('Turn off', `Stop security notices to “${s.name}”? Every subscribed browser is told.`, async () => {
      await disablePush(s); flash('success', `Security notices to ${s.name} are off.`); await render();
    }, { describedBy: offHelp })
  ]);
  const form = h('form', { class: 'stack', id: 'push-form' },
    labeled('Name for this browser', h('input', { name: 'name', value: deviceName(), maxlength: 64, required: true }),
      'A name to tell this browser apart in the list of browsers that get notices.'),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Notify this browser'),
      'Asks the browser for permission to show notifications, then subscribes it and sends a first notice so you can see it works.')));
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const added = await enablePush(field(form, 'name'));
        replace(view, await accountView());
        flash(added.delivered ? 'success' : 'warn', added.delivered ? `Security notices are on for ${added.name}; a first notice is on its way.` : `${added.name} was added, but the first notice could not be delivered (${added.delivery_error || `HTTP ${added.delivery_status}`}).`);
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [
    intro,
    rows.length ? [h('p', { class: 'small' }, offHelp), table(['Browser', 'Push service', 'Added', ''], rows)] : h('p', { class: 'muted' }, 'No browser gets security notices yet.'),
    pushSupported() ? form : h('p', { class: 'muted' }, 'This browser cannot receive push notifications.'),
    out
  ];
}

/** Page #account: balance, deposits, budget limits, security notices and emails, dashboard device. */
export async function accountView() {
  const [a, settings, subscriptions, recovery, signIns] = await Promise.all([api('/api/v1/account'), api('/api/v1/account/settings').catch(() => null), api('/api/v1/push-subscriptions').catch(() => null), api('/api/v1/account/recovery').catch(() => null), api('/api/v1/account/clerk-link').catch(() => null)]); state.accountInfo = a;
  const kinds = Object.keys(a.month?.by_kind || {});
  const aggregates = Object.entries(a.today?.aggregates || {});
  const deposit = state.config.local ? localDeposit() : cardDeposit();
  const device = currentDevice();
  const [linked, issuers] = await Promise.all([identitiesSection(), issuersSection()]);
  const signIn = signInSection(signIns);
  const confirming = confirmationSection(() => api('/api/v1/session/confirmation'), c => signIn.update(c));
  confirming.refresh();
  return [
    h('h1', {}, 'Account'),
    pageIntro({
      what: 'Your balance and this month\'s spending, adding credit, spending limits, security notices and emails, linked accounts, the ways back in if you lose your devices, and a copy of your data.',
      why: 'Come here to top up, to cap what a misbehaving key or device could spend, to choose how you hear about changes to your account, and to make sure you cannot be locked out.',
      more: [
        'Amounts are in micro-dollars (µ$): a million make a dollar. Issuing, renewing and checking credentials draw on your balance; revoking is free.',
        h('p', {}, 'Read more in ', h('a', { href: '/docs/accounts.html' }, 'Accounts'), ' and ', h('a', { href: '/docs/concepts/microdollars.html' }, 'Micro-dollars'), ', and see ', h('a', { href: '/pricing.html' }, 'pricing'), '.')
      ]
    }),
    dl([
      ['Account id', h('span', { class: 'mono', id: 'account-id' }, a.account)],
      ['Balance', h('strong', { id: 'account-balance' }, money(a.balance_microdollars))],
      ['Created', date(a.created_at)],
      ['Signed in as', signedInLabel()]
    ]),
    h('h2', {}, `Spend this month (${a.month?.period || ''})`),
    kinds.length
      ? table(['Kind', 'Count', 'Amount'], [...kinds.map(k => [k, num(a.month.counts?.[k]), money(a.month.by_kind[k])]), [h('strong', {}, 'Total'), '', h('strong', {}, money(a.month.spent_microdollars))]])
      : h('p', { class: 'muted' }, 'Nothing spent this month.'),
    h('h3', {}, `Today's small charges (${a.today?.period || ''})`),
    h('p', { class: 'muted small' }, 'Reads, decisions, token exchanges and sign-ins are summed per day and written to the ledger as one row each.'),
    aggregates.length ? table(['Kind', 'Count', 'Amount'], aggregates.map(([k, v]) => [k, num(v.count), money(v.amount)])) : h('p', { class: 'muted' }, 'None today.'),
    h('h2', { id: 'billing' }, 'Add credit'), deposit,
    settings ? [h('h2', {}, 'Limits'), settingsForm(settings)] : null,
    subscriptions ? [h('h2', {}, 'Security notices'), pushSection(subscriptions)] : null,
    settings ? [h('h2', {}, 'Security emails'), emailSection(settings, a)] : null,
    h('h2', { id: 'identities' }, 'Linked accounts'), linked,
    h('h2', { id: 'issuers' }, 'Trusted sign-in issuers'), issuers,
    recovery ? [h('h2', {}, 'Getting back in'), recoverySection(recovery)] : null,
    h('h2', { id: 'confirming' }, 'Confirming it is you'), confirming.box,
    h('h2', {}, 'Google and GitHub sign-ins'), signIn.nodes,
    h('h2', {}, 'Accounts this browser remembers'), rememberedSection(),
    h('h2', {}, 'Sign in with this browser'),
    device
      ? h('p', {}, 'This browser is signed in with its own device credential ', h('a', { href: `#credential/${enc(device.payload.cid)}` }, device.payload.cid), '. Every request is signed with a key that never leaves this browser. Signing out revokes it.')
      : h('p', {}, 'Make this browser a device: it gets a non-extractable key and a credential for devicebasedauth.org with ', h('code', {}, 'dba:session'), `. After that, the dashboard signs each request with that key instead of your sign-in session, and revoking the credential signs this browser out everywhere. Costs ${money(state.config.prices.issue)}.`),
    h('h2', { id: 'export' }, 'Your data'), exportSection()
  ];
}

function localDeposit() {
  const form = h('form', { class: 'row', id: 'deposit-form' },
    labeled('Development credit (USD)', h('input', { name: 'dollars', type: 'number', min: '0.000001', max: '100', step: 'any', value: '5', required: true }),
      'Pretend dollars for trying things out locally, up to $100 at a time.'),
    h('div', {}, withHelp(h('button', { type: 'submit' }, 'Add development credit'), 'Adds that much to this local account\'s balance at once. It is not real money.')));
  const out = h('div', {});
  form.addEventListener('submit', event => {
    event.preventDefault();
    busy(form, async () => {
      try {
        const amount = Math.round(Number(field(form, 'dollars')) * 1_000_000);
        const result = await api('/api/v1/dev/deposit', { method: 'POST', body: { amount_microdollars: amount } });
        flash('success', `Added ${money(amount)}. Balance ${usd(result.balance_microdollars)}.`);
        await refreshStrip(); await render();
      } catch (error) { reveal(out, errorBox(error)); }
    });
  });
  return [notice('info', 'Local development mode: credit is free and not real money.'), form, out];
}

/**
 * Money lives in tally, the shared ledger of devicebasedauth.org, hashbin.org, cronly.org and
 * subetha.us: adding credit, moving it between services and refunds all happen there.
 */
function cardDeposit() {
  const url = state.config.topup_url;
  return [
    h('p', { class: 'muted' }, 'Your balance for devicebasedauth.org is your allowance in tally, the prepaid ledger shared by devicebasedauth.org, hashbin.org, cronly.org and subetha.us. Add credit or move it between services there; it appears here within a minute.'),
    url ? h('p', {}, withHelp(h('a', { class: 'button', href: url }, 'Add credit in tally'), 'Opens tally, where you pay by card and move credit between services.')) : notice('info', 'Payments are not configured on this server.')
  ];
}

// ---------------------------------------------------------------------------------------------
// Transactions and audit trail

/** Page #transactions (or #transactions/audit): the ledger or the audit trail. */
export async function transactions(arg) {
  const tab = arg === 'audit' ? 'audit' : 'ledger';
  const path = tab === 'audit' ? '/api/v1/audit' : '/api/v1/transactions';
  const headers = tab === 'audit' ? ['When', 'Event', 'Details'] : ['When', 'Kind', 'Amount', 'Detail'];
  const rows = items => items.map(t => tab === 'audit'
    ? (({ id: _id, type, at, ...rest }) => [date(at), h('span', { class: 'mono' }, type), h('span', { class: 'mono small' }, Object.entries(rest).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(' · '))])(t)
    : [date(t.created_at), t.kind, h('span', { class: t.amount_microdollars >= 0 ? 'badge badge-ok' : '' }, `${t.amount_microdollars >= 0 ? '+' : '−'}${money(Math.abs(t.amount_microdollars))}`),
      t.aggregate ? `${num(t.count)} × for ${t.period}` : t.detail ? Object.entries(t.detail).map(([k, v]) => `${k}: ${v}`).join(' · ') : t.id]);
  const first = await api(path);
  const t = table(headers, rows(first.items));
  const wrap = h('div', {}, first.items.length ? t : h('p', { class: 'muted' }, 'Nothing yet.'));
  let cursor = first.next_cursor;
  if (cursor) {
    const more = h('button', { type: 'button', class: 'secondary' }, 'Load older');
    const moreHelp = withHelp(more, 'Adds the next page of older rows below.');
    more.addEventListener('click', async () => {
      const next = await api(`${path}?cursor=${enc(cursor)}`);
      const tbody = t.querySelector('tbody');
      for (const cells of rows(next.items)) tbody.append(h('tr', {}, cells.map((cell, i) => h('td', { 'data-label': headers[i] }, cell))));
      cursor = next.next_cursor; if (!cursor) moreHelp.remove();
    });
    wrap.append(moreHelp);
  }
  return [
    h('h1', {}, 'Transactions'),
    pageIntro({
      what: 'Every charge to your devicebasedauth.org balance (Ledger), and every change made to your account (Audit trail).',
      why: 'Come here to see what you paid for and when, or to check who issued, revoked or changed something, for example after a security notice you did not expect.',
      more: [
        'Small charges (reads, decisions, token exchanges and sign-ins) are summed into one ledger row per kind per day. Amounts are in micro-dollars: a million make a dollar.',
        h('p', {}, 'Deposits, transfers and refunds are kept in tally, the ledger your balance comes from. See ', h('a', { href: '/pricing.html' }, 'pricing'), ' for what each kind costs.')
      ]
    }),
    h('div', { class: 'tabs' },
      h('a', { href: '#transactions', class: `button small ${tab === 'ledger' ? '' : 'secondary'}` }, 'Ledger'),
      h('a', { href: '#transactions/audit', class: `button small ${tab === 'audit' ? '' : 'secondary'}` }, 'Audit trail')),
    tab === 'audit' ? h('p', { class: 'muted' }, 'Every issue, renewal, revocation, key change and approval, newest first.')
      : h('p', { class: 'muted', id: 'ledger-note' }, 'Charges here in micro-dollars, newest first. Deposits, transfers and refunds are in ',
        state.config.topup_url ? h('a', { href: state.config.topup_url }, 'your tally statement') : 'tally', '.'),
    wrap
  ];
}

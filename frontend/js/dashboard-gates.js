/**
 * Dashboard pages for gates (task B7): the Approvals page lists gate requests, the Gates page sets
 * up the devices and factors that answer them and the sign-in gates.
 */
import { api } from './api.js';
import { h, replace, usd, date, relative, copyButton, badge, notice, table } from './html.js';
import { addGateForms } from './dashboard-gate-forms.js';
import { groupInvitesSection, groupGateForm } from './dashboard-group-gates.js';
import { ownerVote, VOTE_HELP } from './dashboard-owner-vote.js';
import { changesSection } from './dashboard-changes.js';
import { dashboardNetSection } from './dashboard-net.js';
import { signInNetSection } from './dashboard-signin-net.js';
import { state, enc, flash, flashError, errorBox, confirmButton, busy, refreshStrip, render, reveal } from './dashboard.js';
import { wordsNote } from './word-code.js';
import { isIdentity } from './dashboard-identity.js';
import { pageIntro, labeled, withHelp, helpId, describe, hint } from './help.js';

// ---------------------------------------------------------------------------------------------
// Approvals: every gate request still waiting or approved (step-up is the owner gate, task B7)

/** What a gate request asks for, in words. */
function requestSubject(r) {
  switch (r.purpose) {
    case 'change': return [h('span', {}, r.change?.summary ?? r.resource), h('div', { class: 'small muted' }, 'a change to your account; also listed under Changes below')];
    case 'authorize': return [h('span', { class: 'mono' }, r.action), h('div', { class: 'small muted' }, `on ${r.audience}${r.resource ? ` · resource ${r.resource}` : ''}`), r.extra ? h('div', { class: 'small muted' }, 'the site asks for this approval too, beyond what the credential needs') : null].filter(Boolean);
    case 'confirm': return [h('span', {}, 'Confirm this credential'), h('div', { class: 'small muted' }, 'periodic confirmation: it stops working without one')];
    case 'sign_in': return [h('span', {}, `Sign in to ${r.audience}`), h('div', { class: 'small muted' }, 'with Sign in with devicebasedauth.org')];
    case 'dashboard': return [h('span', {}, 'Sign in to this dashboard'), h('div', { class: 'small muted' }, 'a new session waits for its sign-in gate')];
    case 'settings': return [h('span', {}, 'Loosen your sign-in gates'), h('div', { class: 'small muted' }, 'a change waits for your current gates')];
    case 'recover': return [h('span', {}, 'Recover your account onto a new device'), h('div', { class: 'small muted' }, 'after losing every device; approve only if it is you, typing the number it shows')];
    case 'reverify': return [h('span', {}, 'Confirm it is you'), h('div', { class: 'small muted' }, 'a dashboard device asks before changing account settings (it shows a number to type)')];
    default: return [h('span', {}, r.purpose)];
  }
}

/** Whether a request's entry still waits for an answer, or was approved and waits out a mandatory wait. */
function entryWaits(r, e) {
  const open = r.status === 'pending' && e.expires_in > 0;
  return {
    waiting: open && !e.answer && !e.outcome,
    waitingForTime: open && e.answer?.decision === 'allow' && e.wait_remaining_s > 0
  };
}

const allowedOrDenied = decision => decision === 'allow' ? 'Allowed' : 'Denied';

/** How a request's entry stands, in words: answered (by whom), decided by timeout, or when it will be. */
function entryStatus(e, { waiting, waitingForTime }, labels) {
  if (e.answer) return `${e.answer.decision === 'allow' ? (waitingForTime ? 'Approved; waiting' : 'Allowed') : e.answer.reason === 'not_them' ? 'Denied as not you' : 'Denied'} by ${e.answer.gate === 'owner' ? 'you' : labels.get(e.answer.gate) || e.answer.gate}`;
  if (e.outcome) {
    if (e.by === 'timeout') return `${allowedOrDenied(e.outcome)}: nobody answered`;
    if (e.by === 'identity_check_expired') return 'Denied: by the time the rest was approved, the check that it is you was over ten minutes old. Ask again to have it repeated';
    if (e.by === 'by_timeout_refused') return 'Denied: nobody answered, and the site refuses allows by timeout';
    return allowedOrDenied(e.outcome);
  }
  const confirmed = e.gates.find(g => isIdentity(g) && g.approvals);
  const votes = e.gates.find(g => (g.on_deny === 'vote' || g.owner_votes) && g.approvals);
  const count = votes ? ` So far ${votes.approvals.length} for${votes.refusals ? `, ${votes.refusals.length} against` : ''}.` : confirmed ? ` So far ${confirmed.approvals.length} confirmed that it is you.` : '';
  return waiting ? `${allowedOrDenied(e.on_timeout)} ${relative(Math.floor(Date.now() / 1000) + e.expires_in)} unless answered.${count}` : 'No longer waiting';
}

/** Page #approvals: gate requests waiting or approved, polled while open. */
export async function approvals(_arg, current) {
  const list = h('div', { id: 'approval-list' });
  // One hint per kind of per-row button, shared by every row (help.js describe()).
  const item = (name, ...text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', ...text);
  const approveHelp = item('Approve', 'answers yes for you (the built-in owner gate). The request goes ahead once every one of its entries is approved and any mandatory wait is over. Approve only if you recognize the device, the action and the site.');
  const denyHelp = item('Deny', 'refuses it: the device or site is told no, and the same request stays refused until its time runs out. During a mandatory wait it also takes back your approval.');
  const factorHelp = item('Answer with a code or security key', 'opens the request\'s approval page, where you type your authenticator code or touch your security key. This dashboard cannot answer for those gates.');
  const voteHelp = item(...VOTE_HELP);
  const rowHelp = h('ul', { class: 'button-help' }, approveHelp, denyHelp, factorHelp, voteHelp);
  let labels = new Map();
  const gateName = g => g.id === 'owner' ? 'You (this dashboard)' : `${labels.get(g.id) || g.id} (${GATE_KINDS[g.kind] || g.kind})`;
  const entryCell = (r, e, index) => {
    const { waiting, waitingForTime } = entryWaits(r, e);
    const owner = e.gates.some(g => g.id === 'owner');
    const factor = e.gates.some(g => g.kind === 'totp' || g.kind === 'webauthn');
    return h('div', { class: 'stack small', dataset: { entry: index } },
      h('div', {}, e.gates.map(gateName).join(' or ')),
      waiting ? e.gates.filter(g => g.delivery === 'failed').map(g => h('div', {}, `Could not be reached: ${gateName(g)}.`)) : null,
      e.wait_remaining_s > 0 ? h('div', { class: 'muted' }, `Mandatory wait: ${e.wait_remaining_s} seconds remain. Approval cannot shorten it.`) : null,
      h('div', { class: 'muted' }, entryStatus(e, { waiting, waitingForTime }, labels)),
      (waiting || waitingForTime) && owner ? h('div', { class: 'actions' },
        waiting ? describe(h('button', { type: 'button', class: 'small', onclick: () => decide(r, index, true) }, 'Approve'), approveHelp) : null,
        describe(h('button', { type: 'button', class: 'secondary small', onclick: () => decide(r, index, false) }, 'Deny'), denyHelp)) : null,
      waiting || waitingForTime ? ownerVote(r, e, index, voteHelp, load) : null,
      waiting && factor && r.approve_url ? describe(h('a', { href: r.approve_url, class: 'button small secondary' }, 'Answer with a code or security key'), factorHelp) : null);
  };
  const load = async () => {
    let data;
    try { data = await api('/api/v1/gate-requests'); } catch (error) { replace(list, errorBox(error)); return; }
    if (!current()) return;
    if (!data.items.length) { replace(list, h('p', { class: 'muted' }, 'Nothing is waiting for your approval.')); return; }
    replace(list, rowHelp, table(['Asked by', 'Wants to', 'Requested', 'Gates', 'Status'], data.items.map(r => [
      [h('strong', {}, r.device_name || (r.purpose === 'dashboard' || r.purpose === 'settings' ? 'You' : 'Unnamed device')), r.cid ? h('div', { class: 'small' }, h('a', { href: `#credential/${enc(r.cid)}` }, r.cid)) : null],
      [requestSubject(r), r.status === 'pending' ? wordsNote(r) : null],
      relative(Math.floor(r.created_at / 1000)),
      r.entries.map((e, i) => entryCell(r, e, i)),
      [badge(r.status), r.by_timeout ? h('div', { class: 'small muted' }, 'by timeout') : null]
    ])));
  };
  const decide = async (r, entry, approve) => {
    try {
      const answered = await api(`/api/v1/gate-requests/${enc(r.id)}/answer`, { method: 'POST', body: { entry, gate: 'owner', decision: approve ? 'allow' : 'deny' } });
      flash('success', !approve ? 'Denied.' : answered.status === 'allowed' ? 'Approved for the next use.' : 'Approval recorded; remaining gates and mandatory waits still apply.');
    } catch (error) { flashError(error); }
    await load();
  };
  try { labels = new Map((await api('/api/v1/gates')).items.map(g => [g.id, g.label])); } catch { /* ids are shown instead */ }
  // Always shown: circle members are asked here too, also where nobody can make a group gate.
  const invites = groupInvitesSection(current);
  const changes = changesSection(current);
  await Promise.all([load(), changes.load(), invites.load()]);
  state.pollTimer = setInterval(() => { if (current()) { load(); changes.load(); invites.load(); } }, 10000);
  return [
    h('h1', {}, 'Approvals'),
    pageIntro({
      what: 'Requests waiting for one of your gates, and requests from other accounts\' group gates that ask you. Approve or deny the ones that name you.',
      why: 'When a device, a site or a sign-in says it is waiting for approval, this is where you see what it asks for and answer it. The list refreshes every 10 seconds.',
      more: [
        'Requests come from grants with require.gates or require.step_up, periodic confirmations of credentials, sign-ins with sign-in gates (to sites and to this dashboard), changes that loosen your sign-in gates, and recoveries of your account onto a new device.',
        'You answer here only for entries that name you (the built-in owner gate). Authenticator codes and security keys answer on the request\'s approval page; devices, approval services, Duo, Okta Verify and group members answer on their own. Where a circle counts your own vote, you give it here with a passkey. If nobody answers in time, an entry allows or denies as its grant or setting says.',
        h('p', {}, `Each gate a request contacts is charged to your balance once, when the request opens (${usd(state.config.prices.gate)} for most gates; see `, h('a', { href: '/pricing.html' }, 'pricing'), '). Read more in ', h('a', { href: '/docs/concepts/gate.html' }, 'Gate'), '.')
      ]
    }),
    invites.questions, list,
    h('h2', {}, 'Changes asked for'),
    h('p', { class: 'small muted' }, 'Account changes a device or API key may not make alone, such as adding a gate. Nothing changes until you approve.'),
    changes.box,
    h('h2', {}, 'Group invites'),
    invites.box
  ];
}

// ---------------------------------------------------------------------------------------------
// Gates (task B7): devices and factors that approve requests named in require.gates

const GATE_KINDS = { owner: 'Account owner', 'dba-device': 'Device', totp: 'Authenticator app (TOTP)', webauthn: 'Security key or passkey', webhook: 'Approval service (webhook)', duo: 'Duo Push', 'okta-verify': 'Okta Verify push', circle: 'My chosen circle', identity: 'People who confirm it is me', group: 'Members of a vendor group', digital_credential: 'Digital credential (ID / mDL)' };

/** Is this gate managed on the My circle page? */
const hasMembers = g => g.kind === 'circle' || isIdentity(g);

/** Send a webhook gate a signed gate.test message and say what its service answered. */
function testGateButton(gate) {
  const button = h('button', { type: 'button', class: 'secondary small', dataset: { test: gate.id } }, `Test (${usd(state.config.prices.read)})`);
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const r = await api(`/api/v1/gates/${enc(gate.id)}/test`, { method: 'POST', body: {} });
      if (r.delivered) flash('success', `“${gate.label}” answered HTTP ${r.status}${r.decision ? ` with “${r.decision}” (a test decides nothing)` : ''}.`);
      else flash('error', `“${gate.label}” did not answer: ${r.status ? `HTTP ${r.status}` : r.error || 'no answer'}. It must answer 2xx within 10 seconds, without redirecting.`);
      await refreshStrip();
    } catch (error) { flashError(error); }
    finally { button.disabled = false; }
  });
  return button;
}

/** Page #gates: add, set up, test and delete gates; sign-in gates and recovery codes. */
export async function gatesView(_arg, current) {
  const [gates, devices] = await Promise.all([api('/api/v1/gates'), api('/api/v1/devices')]);
  const setup = h('div', { id: 'gate-setup' });
  const item = (name, text) => h('li', { id: helpId() }, h('strong', {}, name), ': ', text);
  const testHelp = item('Test', `sends the approval service a signed test message now and shows what it answered. A test approves nothing. Costs your balance ${usd(state.config.prices.read)} each time.`);
  const deleteHelp = item('Delete', 'removes the gate at once (you are asked to confirm). What could pass only through it is refused from then on, without waiting for a timeout: grants that name only this gate, and sign-ins whose sign-in gates name only it. Cannot be undone. A gate your sign-in gates name cannot be deleted: take it out of them below first (that change waits for the gate\'s own approval), then delete it.');
  const rowHelp = h('ul', { class: 'button-help' }, gates.items.some(g => g.kind === 'webhook') ? testHelp : null, gates.items.some(g => !g.builtin && !hasMembers(g)) ? deleteHelp : null);
  const rows = gates.items.map(g => [
    [h('strong', {}, g.label), h('div', { class: 'small muted' }, GATE_KINDS[g.kind] || g.kind, g.kind === 'group' ? ` · ${g.n} of ${g.members} known member${g.members === 1 ? '' : 's'}${g.exclude_owner ? '' : ', you included'}` : '')],
    h('span', { class: 'mono small' }, g.id),
    g.builtin ? badge('active', 'built in') : [badge(g.state === 'active' ? 'active' : 'pending', g.state), g.active_at ? h('div', { class: 'small muted' }, `starts ${relative(Math.floor(g.active_at / 1000))}, on ${date(g.active_at)}`) : null],
    g.builtin ? '' : hasMembers(g) ? h('a', { href: `#circle/${enc(g.id)}` }, 'Manage circle') : [g.kind === 'webhook' ? describe(testGateButton(g), testHelp) : null, confirmButton('Delete', `Delete gate “${g.label}”? Grants and sign-ins that name only this gate will be refused.`, async () => {
      await api(`/api/v1/gates/${enc(g.id)}`, { method: 'DELETE' });
      flash('success', `Deleted gate “${g.label}”.`); await render();
    }, { confirmLabel: 'Yes, delete', describedBy: deleteHelp })]
  ]);
  const forms = addGateForms(devices, setup);
  const groupForm = await groupGateForm();
  const signIn = await api('/api/v1/settings/sign-in-gates');
  const netSection = await dashboardNetSection(signIn);
  const [session, lists] = await Promise.all([api('/api/v1/session'), api('/api/v1/address-lists').catch(() => ({ items: [] }))]);
  const signInNet = await signInNetSection(signIn, session, lists);
  const settingsBox = h('textarea', { name: 'settings', rows: 8, spellcheck: 'false', value: JSON.stringify({ default: signIn.default, audiences: signIn.audiences, dashboard: signIn.dashboard }, null, 2) });
  const settingsForm = h('form', { class: 'stack', id: 'sign-in-gates-form' },
    labeled('Sign-in gates (JSON)', settingsBox, ['"default" guards Sign in with devicebasedauth.org on every site, "audiences" on named sites (instead of the default), and "dashboard" this dashboard. Each is null or a list of entries as in require.gates, e.g. ',
      h('code', {}, '[{ "any": ["gate_…"], "timeout_s": 300, "on_timeout": "deny" }]'), '. A sign-in then waits until a gate in every entry approves; an entry denies if nobody answers unless it says "on_timeout": "allow".']),
    h('div', { class: 'actions' }, withHelp(h('button', { type: 'submit' }, 'Save sign-in gates'), [h('strong', {}, 'A "dashboard" entry applies to this session too: '),
      'your next dashboard request waits for its gate, and so does every new dashboard sign-in. If the gate is lost and the entry denies on timeout, only a recovery code gets you in (making codes is required first). The owner gate and group gates cannot guard the dashboard. A change that removes gates or lets more through waits for your current gates to approve it. Needs a recent sign-in; announced to your browsers.'])));
  settingsForm.addEventListener('submit', event => {
    event.preventDefault();
    busy(settingsForm, async () => {
      let body; try { body = JSON.parse(settingsBox.value); } catch { flash('error', 'Sign-in gates must be JSON.'); return; }
      try {
        const r = await api('/api/v1/settings/sign-in-gates', { method: 'PUT', body });
        // Loosening (removing gates, or letting more pass) waits for the current gates (202).
        if (r.status === 'pending') flash('info', `This change loosens your sign-in gates, so their current gates must approve it (request ${r.gate_request.id}, number ${r.gate_request.number ?? '—'})${r.gate_request.approve_url ? ' — your browsers were sent an approval link' : ''}. Save again once approved.`);
        else flash('success', 'Saved sign-in gates.');
      }
      catch (error) { flashError(error, () => settingsForm.requestSubmit()); }
    });
  });
  const codesOut = h('div', { id: 'recovery-codes' });
  const makeCodes = h('button', { type: 'button', class: 'secondary', onclick: async () => {
    try {
      const r = await api('/api/v1/settings/recovery-codes', { method: 'POST', body: {} });
      reveal(codesOut, notice('warn', h('p', {}, h('strong', {}, 'Save these now; they are shown only once. '), 'Each opens the dashboard once if your gate is lost.'), h('pre', { class: 'code' }, r.codes.join('\n')),
        withHelp(copyButton('Copy codes', () => r.codes.join('\n')), 'Copies all ten codes, to paste into a password manager or print. Keep them away from this device: they are for when it is lost.')));
    } catch (error) { reveal(codesOut, errorBox(error, { retry: () => makeCodes.click() })); }
  } }, 'Make recovery codes');
  const codesHelp = hint(h('strong', {}, 'Any codes you made before stop working at once. '), 'Makes 10 new one-time codes and shows them once. Each opens this dashboard when its sign-in gate or network rule would stop you (from outside the network, for an hour), or puts a new device on your account after you lose every device. Every use is announced. Free; needs a recent sign-in.');
  describe(makeCodes, codesHelp);
  if (!current()) return [];
  return [
    h('h1', {}, 'Gates'),
    pageIntro({
      what: `Set up gates: your devices, an authenticator app, a security key, your own approval service, Duo${groupForm ? ', Okta Verify or members of a group' : ' or Okta Verify'}, which approve or refuse requests. Here you also choose which gates guard sign-ins, make recovery codes, and limit where this dashboard and your sign-ins work from.`,
      why: [h('strong', {}, 'Sign-in gates and network rules can lock you out of this dashboard: '), 'make recovery codes before setting either, and read the hint by each Save button. Add a gate when a credential should not act alone (deleting data, deploying, paying) or when signing in should need a second factor.'],
      more: [
        'A grant names gates in require.gates (or require.step_up for you, the built-in owner gate); each use then waits until a gate approves or its time runs out. Gates answer on the Approvals page, on a request\'s own approval page, or in their own app. A gate does nothing until a grant or a sign-in gate names it.',
        h('p', {}, `Adding a gate is free. Each request that contacts a gate costs your balance once: ${usd(state.config.prices.gate)} for most gates, ${usd(state.config.prices.gate_webhook)} for an approval service, ${usd(state.config.prices.gate_vendor)} for Duo or Okta Verify${groupForm ? `, plus ${usd(state.config.prices.group_invite)} per member a group gate invites` : ''} (`, h('a', { href: '/pricing.html' }, 'pricing'), ').'),
        h('p', {}, 'Changing gates needs a recent sign-in and is announced to your browsers. Read more in ', h('a', { href: '/docs/concepts/gate.html' }, 'Gate'), ' and ', h('a', { href: '/docs/networks.html' }, 'Networks'), '.')
      ]
    }),
    rowHelp,
    table(['Gate', 'Id', 'State', ''], rows, { id: 'gate-list' }),
    setup,
    h('h2', {}, 'Add a gate'),
    h('div', { class: 'grid' }, ...forms, groupForm),
    h('h2', {}, 'Sign-in gates'),
    settingsForm,
    h('h3', {}, 'Recovery codes'),
    h('p', { class: 'muted small' }, 'A dashboard gate that denies on timeout, or a dashboard network rule, needs recovery codes first, so a lost phone or a new network cannot lock you out.'),
    h('div', { class: 'with-help' }, makeCodes, codesHelp), codesOut,
    netSection,
    signInNet
  ];
}

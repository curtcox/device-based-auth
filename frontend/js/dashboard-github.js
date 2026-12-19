/**
 * The GitHub page (task B12 GH1, B17 VX3/VX7): the account's GitHub App installations, with
 * Install, Disconnect, early revocation of handed-out tokens, and the team sync on organisation
 * installations. Installing goes to GitHub with a `state` this browser keeps in sessionStorage;
 * GitHub sends the browser back to /app.html with `installation_id`, `code` and that `state`, and
 * finishGithubInstall posts them to `POST /api/v1/github/installations`, which proves through the
 * user's own GitHub token that they can see the installation (an id in a URL proves nothing).
 * Everything GitHub names (logins, repositories, permissions) is rendered as text only.
 */
import { api } from './api.js';
import { h, $, replace, notice, table, dl, date, badge } from './html.js';
import { enc, flash, errorBox, confirmButton, busy, render } from './dashboard.js';
import { directoryPanel } from './dashboard-directory.js';
import { installUrl, installReturn } from './github-install.js';
import { pageIntro, buttonHelp } from './help.js';

const PENDING = 'dba-github-install';
function remember(value) { try { value ? sessionStorage.setItem(PENDING, value) : sessionStorage.removeItem(PENDING); } catch { /* private mode: no install return can be finished */ } }
function pending() { try { return sessionStorage.getItem(PENDING); } catch { return null; } }

/** A random state for the install round trip. */
function newState() {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...bytes)).replace(/[+/=]/g, c => ({ '+': '-', '/': '_', '=': '' })[c]);
}

/**
 * On load after GitHub's install: connect the installation this browser started, strip the
 * parameters from the address and open the GitHub page. Returns true when the address held a return.
 */
export async function finishGithubInstall() {
  const back = installReturn(location.search);
  if (!back) return false;
  history.replaceState(null, '', `${location.pathname}#github`);
  if (back.setupAction === 'request') { flash('info', 'GitHub sent the install request to an organization owner. Once they approve it, install again from this page to connect it.'); return true; }
  if (!back.state || back.state !== pending()) { flash('warn', 'This GitHub install was not started from this browser, so it was not connected. Start it with Install on this page.'); return true; }
  remember(null);
  if (!back.code) { flash('warn', `GitHub did not authorize the install${back.error ? ` (${back.error})` : ''}. Nothing was connected.`); return true; }
  try {
    const install = await api('/api/v1/github/installations', { method: 'POST', body: { installation_id: back.installationId, code: back.code } });
    flash('success', `Connected the GitHub App on ${install.target?.login ?? install.id}.`);
  } catch (error) { replace($('#flash'), errorBox(error)); }
  return true;
}

const kindLabel = i => i.account_kind === 'org' ? 'Organization' : 'Personal account';
const permissionText = p => Object.entries(p || {}).map(([k, v]) => `${k}: ${v}`).join(', ') || 'none';

function installCard(install) {
  const state = install.revoked ? 'uninstalled' : install.suspended ? 'suspended' : 'live';
  const repos = install.repositories || [];
  const result = h('div', { role: 'status' });
  const asLink = { id: String(install.id), name: install.target?.login ?? String(install.id), provider: 'github', kinds: [install.account_kind], status: state === 'live' ? 'live' : 'suspended' };
  return h('article', { class: 'card stack' },
    h('h2', {}, install.target?.login ?? `Installation ${install.id}`, ' ', badge(state === 'live' ? 'active' : 'revoked', state)),
    dl([
      ['Installation', h('code', {}, String(install.id))],
      ['Kind', kindLabel(install)],
      ['Permissions', permissionText(install.permissions)],
      ['Repositories', repos.length ? repos.map(r => r.full_name ?? r.name ?? r.id).join(', ') : 'all or none (as chosen at GitHub)'],
      ['Features', (install.features || []).join(', ') || '—']
    ]),
    state === 'live' ? null : notice('warn', state === 'suspended' ? 'GitHub reports this installation suspended: tokens and the proxy refuse it until it is unsuspended at GitHub.' : 'The App was uninstalled at GitHub. Disconnect it here; install again to reconnect.'),
    install.account_kind === 'org' && state === 'live' ? directoryPanel(asLink) : null,
    result,
    installActions(install, asLink, result));
}

/** Revoke tokens and Disconnect, with what each does. */
function installActions(install, asLink, result) {
  const revoke = h('button', { type: 'button', class: 'secondary small', onclick: event => busy(event.currentTarget.parentNode, async () => {
    try {
      const { revoked, total } = await api(`/api/v1/github/installations/${enc(install.id)}/revoke-tokens`, { method: 'POST', body: {} });
      replace(result, notice('success', total ? `Revoked ${revoked} of ${total} handed-out GitHub tokens.` : 'No handed-out GitHub tokens were live.'));
    } catch (error) { replace(result, errorBox(error)); }
  }) }, 'Revoke handed-out tokens');
  const disconnect = confirmButton('Disconnect', `Disconnect ${asLink.name}? DBA stops using it for this account and revokes its handed-out tokens; uninstall the App at GitHub too.`, async () => {
    await api(`/api/v1/github/installations/${enc(install.id)}`, { method: 'DELETE' });
    flash('success', `Disconnected ${asLink.name}.`); await render();
  });
  return h('div', { class: 'stack' }, h('div', { class: 'actions' }, revoke, disconnect), buttonHelp([
    [revoke, 'Ends every GitHub token devicebasedauth.org has handed out for this installation, before they expire on their own. Use it if a device or job holding one may be compromised. Holders can ask for new tokens if their grants still allow it.'],
    [disconnect.querySelector('button'), 'Stops devicebasedauth.org using this installation for your account and revokes its handed-out tokens, so devices, jobs and syncs that use it start failing. The App stays installed at GitHub until you uninstall it there.']
  ]));
}

/** What the GitHub page is for. */
const githubIntro = () => pageIntro({
  what: 'Connect devicebasedauth.org’s GitHub App to your GitHub accounts and organizations, see what each installation may do, and revoke its tokens or disconnect it.',
  why: 'Connect one when your devices, jobs or sites should work with GitHub repositories without anyone storing a GitHub token. GitHub Actions workflows can get credentials without it, through a trust policy.',
  more: [
    'GitHub decides what the App may touch: the repositories and permissions you approve when installing. Within that, devicebasedauth.org gives each device or job only a short-lived token narrowed to what its grants allow, or makes the call for it. Organization installations can also copy team membership daily for grants that require it.',
    h('p', {}, 'Read more in ', h('a', { href: '/docs/github.html' }, 'Building with GitHub'), ' and ', h('a', { href: '/docs/concepts/trust-policy.html' }, 'Trust policy'), '.')
  ]
});

/** The GitHub page. */
export async function githubView() {
  let info;
  try { info = await api('/api/v1/github/install'); } catch (error) {
    if (error.code === 'provider_not_available') return [h('h1', {}, 'GitHub'), githubIntro(), notice('info', 'DBA’s GitHub App is not open yet. Workload trust policies for GitHub Actions work without it (Docs → GitHub).')];
    throw error;
  }
  const { items } = await api('/api/v1/github/installations');
  const out = h('div', { role: 'status' });
  const install = h('button', { type: 'button', onclick: () => {
    if (!info.authorize_url) { replace(out, notice('error', 'The GitHub App is not configured on this server.')); return; }
    const state = newState(); remember(state); location.assign(installUrl(info.authorize_url, state));
  } }, 'Install the GitHub App');
  return [
    h('h1', {}, 'GitHub'), githubIntro(),
    h('p', { class: 'muted' }, 'Install DBA’s GitHub App on the accounts and repositories you choose. DBA then hands short-lived, narrowed GitHub tokens (or makes the call itself) to your devices, jobs and sites under ordinary grants; no site holds a GitHub secret.'),
    h('div', { class: 'actions' }, install), buttonHelp([[install, 'Takes you to GitHub to choose an account and its repositories and approve the App’s permissions, then back here to connect the installation. Devices and jobs whose grants allow it can then act on those repositories within those permissions. Use it to connect a new account, or again to connect one an organization owner approved.']]), out,
    items.length ? h('div', { class: 'stack' }, ...items.map(installCard)) : notice('info', 'No GitHub installations are connected to this account.'),
    h('details', {}, h('summary', {}, 'What each account kind offers'),
      table(['Kind', 'Features'], Object.values(info.account_kinds || {}).map(k => [k.label, (k.features || []).join(', ')]))),
    h('p', { class: 'muted small' }, `Connected installations are re-read from GitHub on every page load. Last loaded ${date(Date.now())}.`)
  ];
}

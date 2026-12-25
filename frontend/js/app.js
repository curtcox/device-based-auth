/**
 * The dashboard: hash-routed sections over the account API. Everything the API returns about
 * devices and credentials is untrusted (device names, grants, audience descriptions), so the UI
 * is built with h(), which only ever sets text and attributes.
 *
 * This is the entry point: it maps each #hash to its page module and boots sign-in. The shared
 * shell (state, flash messages, the account strip and the router) is dashboard.js.
 */
import { initAuth, preloadSdk } from './auth.js';
import { renderSignIn } from './sign-in.js';
import { $, replace } from './html.js';
import { state, setViews, render, refreshStrip, clearFlash, errorBox, flash, flashError } from './dashboard.js';
import { resumeSignIn, CONFIRMED_EVENT } from './confirm-sign-in.js';
import { lockView } from './dashboard-lock.js';
import { netLockView } from './dashboard-net.js';
import { credentials, credential, devices, panic } from './dashboard-credentials.js';
import { approvals, gatesView } from './dashboard-gates.js';
import { issue, keys, tokens } from './dashboard-api-access.js';
import { accountView, transactions } from './dashboard-account.js';
import { sitesView } from './dashboard-sites.js';
import { audiences } from './dashboard-audiences.js';
import { circleView, circleJoinView } from './dashboard-circle.js';
import { linksView } from './dashboard-links.js';
import { finishVendorLink } from './dashboard-identities.js';
import { rolesView } from './dashboard-roles.js';
import { networksView } from './dashboard-networks.js';
import { casView } from './dashboard-cas.js';
import { heldView } from './dashboard-held.js';
import { githubView, finishGithubInstall } from './dashboard-github.js';

setViews({ roles: rolesView, circle: circleView, 'circle-join': circleJoinView, sites: sitesView, credentials, credential, devices, approvals, gates: gatesView, issue, tokens, account: accountView, transactions, keys, audiences, links: linksView, networks: networksView, cas: casView, held: heldView, github: githubView, panic }, lockView, netLockView);

// ---------------------------------------------------------------------------------------------
// Boot

async function signedIn() {
  replace($('#sign-in-area'));
  $('#app-layout').hidden = false;
  $('#circle-nav').hidden = !state.config.circles;
  await refreshStrip();
  if (!await finishGithubInstall()) await finishVendorLink();
  await render();
  // Back from Google or GitHub after "Confirm with Google or GitHub": the change was not made yet.
  window.addEventListener(CONFIRMED_EVENT, ({ detail }) => { if (detail) flashError(detail); else flash('success', 'Confirmed: it is you. For the next 10 minutes this browser can make the change you were making. Make it again now.'); });
  resumeSignIn();
}

async function boot() {
  preloadSdk();
  const auth = await initAuth();
  state.config = auth.config;
  window.addEventListener('hashchange', () => { clearFlash(); render(); });
  if (auth.mode) return signedIn();
  await renderSignIn($('#sign-in-area'), { title: 'Sign in to your dashboard', intro: 'See every device and credential you issued, approve requests, and revoke anything.', onSignedIn: signedIn });
}

boot().catch(error => replace($('#sign-in-area'), errorBox(error)));

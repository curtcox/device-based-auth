/**
 * Sign-in for every page. Three ways to be signed in, in order of preference:
 *
 *  1. device — this browser holds a devicebasedauth.org credential for our own audience with
 *     `dba:session` (Stage B dogfooding, master plan §9.2): each request carries the credential
 *     and a fresh DPoP proof, and revoking the credential ends the session everywhere.
 *  2. clerk  — a Clerk session (production), sent as `Authorization: Bearer <session token>`.
 *  3. local  — local development only: an account name kept in localStorage and sent as
 *     `Authorization: LocalDev <name>`. The server refuses it outside local mode.
 */
import { h, replace, notice } from './html.js';
import { pageIntro, labeled, withHelp } from './help.js';
import { errorNotice } from './errors.js';

const LOCAL_KEY = 'dba-local-user';
// Clerk refuses sign-in from clerk-js versions it calls outdated (v5 stopped working in November
// 2026). Since v6 the sign-in UI is a separate package that registers its constructor on window.
const CLERK_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/clerk-js@6/dist/clerk.browser.js';
const CLERK_UI_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/ui@1/dist/ui.browser.js';
/** The SDK slot that holds the dashboard's own device credential. */
export const DEVICE_SLOT = 'dashboard';
export const SESSION_ACTION = 'dba:session';

let configPromise = null;
let sdkPromise = null;
let clerk = null;
let device = null;
let mode = null;
let localName = null;

/** GET /api/public/config, fetched once per page. */
export function getConfig() {
  configPromise ||= fetch('/api/public/config').then(async response => {
    if (!response.ok) throw new Error(`Could not load the site configuration (HTTP ${response.status})`);
    return response.json();
  });
  return configPromise;
}

function store() { try { return window.localStorage; } catch { return null; } }

/** The local development account name, or null. */
export function localUser() { try { return store()?.getItem(LOCAL_KEY) || null; } catch { return null; } }

/** Remember a local development account name (local mode only). */
export function setLocalUser(name) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(name)) throw new Error('Use 1–128 letters, digits, "-" or "_"');
  try { store()?.setItem(LOCAL_KEY, name); } catch { /* private mode: lasts for this page only */ }
  localName = name; mode = 'local';
}

/**
 * Each local sign-in is its own session, as a Clerk sign-in is (the dashboard sign-in gate
 * confirms sessions one by one). Kept with the name; a new sign-in starts a new one.
 */
let localSessionId = null;
function localSession() {
  if (localSessionId) return localSessionId;
  try { localSessionId = store()?.getItem(`${LOCAL_KEY}:session`) || null; } catch { localSessionId = null; }
  if (!localSessionId) {
    localSessionId = [...crypto.getRandomValues(new Uint8Array(9))].map(b => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
    try { store()?.setItem(`${LOCAL_KEY}:session`, localSessionId); } catch { /* this page only */ }
  }
  return localSessionId;
}

/** Load the browser SDK once (it is only needed for device sign-in). */
function sdk() { sdkPromise ||= import('/sdk/dba.js'); return sdkPromise; }

/** A DBA SDK instance for the dashboard's device slot, or another slot of this site. */
export async function dashboardDevice(name = DEVICE_SLOT) {
  const { DBA } = await sdk();
  return new DBA({ origin: location.origin, name });
}

/**
 * Sign this browser in with a credential approved for the key in another slot (pair-new.js),
 * leaving the account it was in: that credential is revoked, then its key forgotten.
 */
export async function adoptDevice(slot, credential) {
  const dba = await dashboardDevice();
  if (await dba.ready()) await dba.revoke().catch(() => dba.forget());
  dba.state = { ...slot.state, credential };
  await dba.save(); await slot.forget();
  device = dba; mode = 'device';
}

async function loadDevice(config) {
  try {
    const dba = await dashboardDevice();
    if (!await dba.ready()) return null;
    if (!dba.payload?.aud?.includes(config.audience) || !dba.allows(SESSION_ACTION)) return null;
    return dba;
  } catch { return null; }
}

function loadScript(src, data = {}) {
  const script = document.createElement('script');
  script.src = src; script.crossOrigin = 'anonymous'; script.async = true;
  Object.assign(script.dataset, data);
  return new Promise((resolve, reject) => {
    script.onload = resolve; script.onerror = () => reject(Object.assign(new Error('Could not load the sign-in service'), { code: 'sign_in_unavailable' }));
    document.head.append(script);
  });
}

async function loadClerk(key) {
  await Promise.all([
    window.Clerk ? null : loadScript(CLERK_SRC, { clerkPublishableKey: key }),
    window.__internal_ClerkUICtor ? null : loadScript(CLERK_UI_SRC),
  ]);
  await window.Clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor } });
  return window.Clerk;
}

/**
 * Work out who is signed in. Clerk is only loaded when no device credential is available, so
 * a browser signed in with its own device never needs a Clerk session.
 * @returns {Promise<{mode: string|null, config: object}>}
 */
export async function initAuth() {
  const config = await getConfig();
  device = await loadDevice(config);
  if (device) mode = 'device';
  else if (config.local) { localName = localUser(); mode = localName ? 'local' : null; }
  else if (config.clerk_publishable_key) { clerk = await loadClerk(config.clerk_publishable_key); mode = clerk.user ? 'clerk' : null; }
  else mode = null;
  return { mode, config };
}

/** The current sign-in mode: 'device', 'clerk', 'local' or null. */
export function authMode() { return mode; }

/** A short description of who is signed in, for the header. */
export function signedInLabel() {
  if (mode === 'device') return `This browser (${device.payload?.device?.name || 'device credential'})`;
  if (mode === 'clerk') return clerk?.user?.primaryEmailAddress?.emailAddress || clerk?.user?.username || 'Signed in';
  if (mode === 'local') return `Local account "${localName}"`;
  return 'Signed out';
}

/** The dashboard device credential in use, if any. */
export function currentDevice() { return mode === 'device' ? device : null; }

/**
 * Authorization headers for one request. Device proofs are bound to the method and URL.
 * @param {string} method
 * @param {string} url absolute URL
 */
export async function authHeaders(method, url) {
  if (mode === 'device' && device) return device.headers(method, url);
  if (mode === 'clerk' && clerk?.session) { const token = await clerk.session.getToken(); return token ? { Authorization: `Bearer ${token}` } : {}; }
  if (mode === 'local' && localName) return { Authorization: `LocalDev ${localName} ${localSession()}` };
  return {};
}

/**
 * Called by api() on a 401 before handleUnauthorized: a dashboard device's request met an account
 * object that just started and asks for its DPoP nonce. True when it should be sent again.
 */
export async function nonceChallenge(url, response) {
  if (mode !== 'device' || !device) return false;
  if (await device.nonceChallenge(url, response)) return true;
  // Requests sent together are all asked for the same nonce. The SDK says yes to the first only, as
  // it holds that nonce by then; the others were still sent without it. api() limits the tries.
  return response.status === 401 && (await response.clone().json().catch(() => null))?.code === 'use_dpop_nonce';
}

/**
 * Called by api() on a 401. A revoked or expired dashboard credential is forgotten so the page
 * can fall back to another sign-in. Returns true when a retry might succeed.
 */
export async function handleUnauthorized() {
  if (mode !== 'device') return false;
  try { await device.forget(); } catch { /* already gone */ }
  device = null;
  const config = await getConfig();
  if (config.local) { localName = localUser(); mode = localName ? 'local' : null; }
  else if (config.clerk_publishable_key) { clerk ||= await loadClerk(config.clerk_publishable_key); mode = clerk.user ? 'clerk' : null; }
  else mode = null;
  return mode !== null;
}

/**
 * Sign in again for an operation that needs a recent sign-in (403 reverification_required).
 * Only a Clerk session can do that: sign out of Clerk and come back to the sign-in panel.
 * Returns false when this sign-in mode cannot re-verify.
 */
export async function reauthenticate() {
  if (mode !== 'clerk' || !clerk) return false;
  await clerk.signOut();
  location.reload();
  return true;
}

/**
 * A Clerk session token for linking a password sign-in to this account (task B9): loads Clerk
 * if needed, opens its sign-up window when nobody is signed in to it, and waits for the sign-in.
 * The dashboard keeps using this browser's device; the token is only sent to be linked.
 */
export async function clerkTokenForLinking() {
  const config = await getConfig();
  if (!config.clerk_publishable_key) throw new Error('This server has no Google or GitHub sign-in');
  clerk ||= await loadClerk(config.clerk_publishable_key);
  if (!clerk.user) {
    await new Promise(resolve => {
      const stop = clerk.addListener(({ user }) => { if (user) { stop?.(); resolve(); } });
      clerk.openSignUp({});
    });
  }
  return clerk.session.getToken();
}

/**
 * The session token of a Google or GitHub sign-in made now, to prove it is the owner at a browser
 * signed in as a device (confirm-sign-in.js). An older session is ended first, since only a fresh
 * one counts. Signing in may leave the page: with `fresh` false it picks up the sign-in on return.
 */
export async function clerkSignInToken({ fresh }) {
  const config = await getConfig();
  if (!config.clerk_publishable_key) throw new Error('This server has no Google or GitHub sign-in');
  clerk ||= await loadClerk(config.clerk_publishable_key);
  if (fresh && clerk.user) await clerk.signOut(() => {});
  if (!clerk.user) {
    await new Promise(resolve => {
      let stop = null; let done = false;
      stop = clerk.addListener(({ user }) => { if (user && !done) { done = true; stop?.(); resolve(); } });
      if (fresh) clerk.openSignIn({ fallbackRedirectUrl: location.href, forceRedirectUrl: location.href });
    });
  }
  return clerk.session.getToken();
}

/** End the sign-in that clerkSignInToken used; the device stays signed in. */
export async function endClerkSession() { if (mode === 'device' && clerk?.user) await clerk.signOut(() => {}); }

/** Sign out. A device-credential session revokes its own credential (free) and forgets the key. */
export async function signOut() {
  if (mode === 'device' && device) { try { await device.revoke(); } catch { await device.forget().catch(() => {}); } }
  else if (mode === 'clerk' && clerk) await clerk.signOut();
  try { store()?.removeItem(LOCAL_KEY); store()?.removeItem(`${LOCAL_KEY}:session`); } catch { /* nothing stored */ }
  localName = null; mode = null; device = null; localSessionId = null;
  location.reload();
}

/**
 * Enroll this browser as a device for the dashboard: a non-extractable key in IndexedDB and a
 * credential for our own audience with dba:session. Call from a click handler (it opens the
 * approval popup, which the signed-in owner approves).
 * @param {string} name device name shown in the dashboard
 */
export async function enrollDashboardDevice(name) {
  const config = await getConfig();
  const dba = await dashboardDevice();
  await dba.enroll({ aud: [config.audience], grants: [{ actions: [SESSION_ACTION] }], device: { name, kind: 'browser' } });
  device = dba; mode = 'device';
  return dba;
}

/** Preload the SDK so a later click can open the approval popup without delay. */
export function preloadSdk() { sdk().catch(() => {}); }

/**
 * Render a sign-in panel into a container. Resolves (and calls onSignedIn) once signed in.
 * @param {HTMLElement} container
 * @param {{ title?: string, intro?: string, onSignedIn: () => void }} options
 */
export async function renderSignIn(container, { title = 'Sign in', intro = '', onSignedIn }) {
  const config = await getConfig();
  const panel = h('section', { class: 'panel sign-in' }, h('h2', {}, title), intro ? pageIntro({
    what: intro,
    why: config.local
      ? 'This is a local development server: pick an account name to act as that account. Nothing here touches real money.'
      : 'Sign in to reach your account. A browser you made into one of your devices signs in by itself and never shows this.',
    more: [
      'There are several ways in. A browser that holds one of your dashboard device credentials signs in by itself. A new one joins the account of a device you already have when you point one at the other\'s screen. An account with a Google or GitHub sign-in uses that. An account that has lost every device gets back in on the recovery page, with a recovery code, a passkey or another device, or its verified email address.',
      h('p', {}, 'How accounts, devices and recovery fit together: ', h('a', { href: '/docs/accounts.html' }, 'Accounts'), '.')
    ]
  }) : null);
  replace(container, panel, h('p', { class: 'muted small', id: 'sign-in-alternatives' }, 'New here? Sign in with Google or GitHub to create an account, or ', h('a', { href: '/signup.html' }, 'create one with only this browser'), ' and a card. Lost your devices? ', h('a', { href: '/recover.html' }, 'Recover your account'), '.'));
  const { useAnotherDevice } = await import('./pair-new.js');
  panel.append(useAnotherDevice({ onSignedIn }));
  if (config.local) {
    const name = h('input', { name: 'user', value: 'developer', required: true, pattern: '[a-zA-Z0-9_\\-]{1,128}', autocomplete: 'username' });
    const use = h('button', { type: 'submit' }, 'Use local account');
    const form = h('form', { class: 'stack', id: 'local-sign-in' },
      labeled('Local account name', name, 'Any name of 1–128 letters, digits, "-" or "_". Each name is its own account on this server; type the same name again to come back to it.'),
      withHelp(use, 'Signs this browser in as that account, with no password. The name is kept in this browser until you sign out.'),
      h('p', { class: 'muted small' }, 'Local development mode: accounts are names, and credit comes from the free development deposit.'));
    form.addEventListener('submit', event => {
      event.preventDefault();
      try { setLocalUser(form.elements.user.value.trim()); onSignedIn(); }
      catch (error) { form.append(errorNotice(error)); }
    });
    panel.append(form);
    return;
  }
  if (!config.clerk_publishable_key) { panel.append(notice('warn', 'Sign-in is being configured. Please check back soon.')); return; }
  try { clerk ||= await loadClerk(config.clerk_publishable_key); }
  catch (error) { panel.append(errorNotice(error)); return; }
  const button = h('button', { type: 'button' }, 'Sign in with Google or GitHub');
  button.addEventListener('click', () => clerk.openSignIn({ fallbackRedirectUrl: location.href, forceRedirectUrl: location.href }));
  panel.append(withHelp(button, 'Opens the sign-in window, run for us by Clerk, and brings you back to this page. The first time, this creates your account. If you have an account that uses only its devices, this opens it only after you link the sign-in on the Account page.'),
    h('p', { class: 'muted small' }, 'After your first sign-in you can make this browser a device and sign in with it instead.'));
  let done = false;
  clerk.addListener(({ user }) => { if (user && !done) { done = true; mode = 'clerk'; onSignedIn(); } });
}

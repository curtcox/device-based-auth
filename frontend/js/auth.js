/**
 * Sign-in for every page. Three ways to be signed in, in order of preference:
 *
 *  1. device — this browser holds a devicebasedauth.org credential for our own audience with
 *     `dba:session` (Stage B dogfooding, master plan §9.2): each request carries the credential
 *     and a fresh DPoP proof, and revoking the credential ends the session everywhere.
 *  2. clerk  — a Clerk session (production), sent as `Authorization: Bearer <session token>`.
 *  3. local  — local development only: an account name kept in localStorage and sent as
 *     `Authorization: LocalDev <name>`. The server refuses it outside local mode.
 *
 * A browser can be signed in to several accounts: as a device of any number of them, each with a key
 * and slot of its own, and with one Google or GitHub sign-in (or local name) beside those. A tab acts
 * as one of them, and says which on every request (todo/right_account.md `^ra-several`).
 *
 * The panel that offers these, and what holds a page to one account, are in sign-in.js.
 */
import { store } from './storage.js';
import { likelyAccount } from './accounts-here.js';
import { forgetProvider, noteProvider, providerNote, setTabAccount, tabAccount } from './tab-account.js';
const LOCAL_KEY = 'dba-local-user';
// Clerk refuses sign-in from clerk-js versions it calls outdated (v5 stopped working in November
// 2026). Since v6 the sign-in UI is a separate package that registers its constructor on window.
const CLERK_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/clerk-js@6/dist/clerk.browser.js';
const CLERK_UI_SRC = 'https://cdn.jsdelivr.net/npm/@clerk/ui@1/dist/ui.browser.js';
/** The SDK slot of the only device a browser could be before it could hold several. It is still read, as its account's. */
const FIRST_SLOT = 'dashboard';
const slotOf = account => `${FIRST_SLOT}:${account}`;
const SESSION_ACTION = 'dba:session';

let configPromise = null;
/** The site's configuration, once initAuth has it. */
let config = null;
let sdkPromise = null;
let clerk = null;
/** Every account this browser is a device of, with its SDK instance. */
let devices = new Map();
let device = null;
/** The account this tab acts as, once known. */
let acting = null;
let mode = null;
let localName = null;
let expected = null;

/** GET /api/public/config, fetched once per page. */
export function getConfig() {
  configPromise ||= fetch('/api/public/config').then(async response => {
    if (!response.ok) throw new Error(`Could not load the site configuration (HTTP ${response.status})`);
    return response.json();
  });
  return configPromise;
}

/**
 * The one account this page is for (todo/right_account.md §3), or null. Every signed-in request then
 * says so (DBA-Account), and the server refuses it before a sign-in to another account opens it.
 */
export function expectAccount(account) { expected = account || null; }
export const expectedAccount = () => expected;

/** The account this tab acts as, or null when signed out or not known yet. */
export const actingAccount = () => (mode ? acting : null);

/** This tab acts as `account` from now on, with the sign-in in use. The server has confirmed it, or will on the next request. */
export function actAs(account) {
  acting = account; setTabAccount(account);
  if (mode === 'clerk') noteProvider(account, providerName(clerk.user));
}

/** The local development account name, or null. */
export function localUser() { try { return store()?.getItem(LOCAL_KEY) || null; } catch { return null; } }

/** Remember a local development account name (local mode only). */
export function setLocalUser(name) {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(name)) throw new Error('Use 1–128 letters, digits, "-" or "_"');
  try { store()?.setItem(LOCAL_KEY, name); } catch { /* private mode: lasts for this page only */ }
  localName = name; mode = 'local'; acting = null;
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

/** A DBA SDK instance for a slot of this site. */
export async function deviceSlot(name) {
  const { DBA } = await sdk();
  return new DBA({ origin: location.origin, name });
}

/**
 * The slot for a sign-up or a recovery, which may take days and whose account is not known at first.
 * One that began before browsers could hold several accounts waits in the first slot.
 */
export async function joiningSlot() {
  const first = await deviceSlot(FIRST_SLOT);
  await first.ready();
  return first.pending ? first : deviceSlot('joining');
}

/** The accounts this browser is a device of, for a page that signs nobody in. */
export async function deviceAccounts() { try { await loadDevices(await getConfig()); } catch { /* the page works without knowing */ } return [...devices.keys()]; }

/** Read which accounts this browser is a device of: credentials of our own audience that may open a session. */
async function loadDevices({ audience }) {
  devices = new Map();
  try {
    const { DBA } = await sdk();
    const names = (await DBA.slots({ origin: location.origin })).filter(name => name === FIRST_SLOT || name.startsWith(slotOf('')));
    for (const name of names) {
      const dba = new DBA({ origin: location.origin, name });
      if (await dba.ready() && dba.payload?.aud?.includes(audience) && dba.allows(SESSION_ACTION)) devices.set(dba.payload.acct, dba);
    }
  } catch { /* IndexedDB is blocked: this browser is no device */ }
}

/**
 * Make the credential in a slot this browser's device for its account, beside the other accounts
 * here, and act as it in this tab. A device it already was of the same account is revoked.
 */
export async function settleDevice(slot) {
  if (!devices.size) await loadDevices(await getConfig());
  const account = slot.payload.acct;
  const old = devices.get(account);
  if (old && old.credential !== slot.credential) await old.revoke().catch(() => old.forget());
  const dba = await deviceSlot(slotOf(account));
  dba.state = { ...slot.state };
  await dba.save(); await slot.forget();
  devices.set(account, dba); device = dba; mode = 'device';
  actAs(account);
  return dba;
}

/**
 * Sign this browser in with a credential approved for the key in another slot (pair-new.js). A
 * credential of another account than this page is for changes nothing.
 */
export async function adoptDevice(slot, credential) { await slot.keep(credential, expected); await settleDevice(slot); }

/** The Google or GitHub sign-in still open in a browser that is signed in as a device: { id, name }, or null. */
export async function leftOverSignIn() {
  if (config?.local) return null;
  const { clerk_publishable_key: key } = await getConfig();
  if (!key) return null;
  clerk ||= await loadClerk(key);
  return clerk.user ? { id: clerk.user.id, name: providerName(clerk.user) } : null;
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

/** The Google or GitHub sign-in of this browser, or its local name: { account, name }, or null. It may have ended since it was noted. */
function providerHere() {
  if (!config?.local) return config?.clerk_publishable_key ? providerNote() : null;
  const name = localUser();
  return name && { account: name, name: 'local account' };
}

/**
 * Every account this browser is signed in to.
 * @returns {{ account: string, device: boolean, name: string, here: boolean }[]} name: what its owner
 *   knows the sign-in by; here: the one this tab acts as
 */
export function signedInAccounts() {
  const provider = providerHere();
  const all = [...devices].map(([account, dba]) => ({ account, device: true, name: dba.payload?.device?.name || 'this browser' }));
  if (provider && !devices.has(provider.account)) all.push({ ...provider, device: false });
  return all.map(one => ({ ...one, here: one.account === actingAccount() }));
}

/** The account a new Google, GitHub or local sign-in here would sign out: one this browser is no device of. */
export const replacedAccount = () => signedInAccounts().find(one => !one.device) ?? null;

/** Use the Google or GitHub sign-in (or local name) in this browser, whatever account it opens. False when there is none. */
export async function useProvider() {
  if (config.local) { localName = localUser(); if (!localName) return false; mode = 'local'; }
  else {
    if (!config.clerk_publishable_key) return false;
    clerk ||= await loadClerk(config.clerk_publishable_key);
    if (!clerk.user) { forgetProvider(); return false; }
    mode = 'clerk';
  }
  device = null; acting = null;
  return true;
}

/** Act as an account this browser is signed in to, in this tab. False when it is not signed in to it. */
export async function switchTo(account) {
  const dba = devices.get(account);
  if (dba) { device = dba; mode = 'device'; } else if (providerHere()?.account !== account || !await useProvider()) return false;
  actAs(account);
  return true;
}

/** The server says the sign-in in use opens another account than this tab thought: it acts as neither. */
export function noteOther(account) {
  if (mode === 'clerk') noteProvider(account, providerName(clerk.user));
  mode = null; device = null; acting = null;
}

/** Remember how this tab is signed in, to come back to it when another sign-in turns out not to help. */
export function keepSignIn() {
  const kept = { mode, device, acting };
  return () => { ({ mode, device, acting } = kept); if (acting) setTabAccount(acting); };
}

/**
 * Work out who this tab is signed in as: the account it acted as before, else the one of those here
 * that was last used, at this site if it was used there. Clerk is only loaded when that takes it, so
 * a browser signed in with its own device never needs a Clerk session. A tab whose account is no
 * longer signed in here, or that left one, is signed in to none: it never slips into another.
 * @param {{ site?: string }} [options] site: the one signing in
 * @returns {Promise<{mode: string|null, config: object}>}
 */
export async function initAuth({ site } = {}) {
  config = await getConfig();
  mode = null; device = null; acting = null;
  await loadDevices(config);
  const before = tabAccount();
  if (before !== null) { if (before) await switchTo(before); return { mode, config }; }
  const among = signedInAccounts().map(one => one.account);
  const next = likelyAccount({ site, among })?.account ?? among[0];
  // Nobody known: a Google or GitHub sign-in may be open whose account has not been asked yet.
  if (next === undefined || !await switchTo(next)) await useProvider();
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

/** What its owner knows a Google or GitHub sign-in by: "Google, ann@example.com". */
function providerName(user) {
  const linked = user?.externalAccounts?.[0];
  const kind = { google: 'Google', github: 'GitHub' }[String(linked?.provider ?? '').replace('oauth_', '')];
  const who = kind === 'GitHub' && linked.username ? `@${linked.username}` : linked?.emailAddress;
  return [kind ?? 'Google or GitHub', who].filter(Boolean).join(', ');
}

/** How this browser is signed in, for its own list of accounts (accounts-here.js). */
export function signedInHow() { return mode === 'clerk' ? { provider: providerName(clerk.user) } : { device: mode === 'device' }; }

/** The dashboard device credential in use, if any. */
export function currentDevice() { return mode === 'device' ? device : null; }

/**
 * Authorization headers for one request. Device proofs are bound to the method and URL.
 * @param {string} method
 * @param {string} url absolute URL
 */
export async function authHeaders(method, url) {
  const signedIn = await signInHeaders(method, url);
  const account = expected ?? acting;
  return account && signedIn.Authorization ? { ...signedIn, 'DBA-Account': account } : signedIn;
}

async function signInHeaders(method, url) {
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
 * can fall back to another sign-in of the same account, and of no other. Returns true when a retry
 * might succeed.
 */
export async function handleUnauthorized() {
  if (mode !== 'device') return false;
  const account = acting;
  try { await device.forget(); } catch { /* already gone */ }
  devices.delete(account); device = null; mode = null;
  return switchTo(account);
}

/**
 * Sign in again for an operation that needs a recent sign-in (403 reverification_required).
 * Only a Clerk session can do that: sign out of Clerk and come back to the sign-in panel.
 * Returns false when this sign-in mode cannot re-verify.
 */
export async function reauthenticate() {
  if (mode !== 'clerk' || !clerk) return false;
  await endProvider();
  location.reload();
  return true;
}

/**
 * The session token of a Google or GitHub sign-in made now, to use once at a browser signed in as a
 * device (sign-in-trip.js). An older session is ended first, since only a fresh
 * one counts. Signing in may leave the page: with `fresh` false it picks up the sign-in on return.
 */
export async function clerkSignInToken({ fresh }) {
  config = await getConfig();
  if (!config.clerk_publishable_key) throw new Error('This server has no Google or GitHub sign-in');
  clerk ||= await loadClerk(config.clerk_publishable_key);
  if (fresh && clerk.user) await endProvider();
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
export async function endClerkSession() { if (mode === 'device' && clerk?.user) await endProvider(); }

/** Ends the last panel's listener: a panel drawn again must not act on the same sign-in twice. */
let stopHearing = null;

/**
 * Offer Google or GitHub on this page: returns what opens the sign-in window, once it has ended the
 * sign-in that is open here, as there is one at a time. `onSignIn` hears each person who arrives, and
 * not the one who was here before.
 */
export async function providerSignIn(onSignIn) {
  clerk ||= await loadClerk((await getConfig()).clerk_publishable_key);
  let here = clerk.user?.id ?? null;
  stopHearing?.();
  stopHearing = clerk.addListener(({ user }) => {
    if (!user) { here = null; return; }
    if (here === user.id) return;
    here = user.id; mode = 'clerk'; device = null; acting = null; onSignIn();
  });
  return async () => {
    if (clerk.user) await endProvider();
    clerk.openSignIn({ fallbackRedirectUrl: location.href, forceRedirectUrl: location.href });
  };
}

/** End this browser's Google or GitHub sign-in, or its local name. Devices stay. */
async function endProvider() {
  forgetProvider(); forgetLocalUser();
  if (config?.clerk_publishable_key && !config.local) { clerk ||= await loadClerk(config.clerk_publishable_key); if (clerk.user) await clerk.signOut(() => {}); }
}

/** End a sign-in just made, and only it: no device is revoked, and the page stays where it is. */
export async function dropSignIn() {
  if (mode === 'clerk' || mode === 'local') await endProvider();
  mode = null; acting = null;
}

function forgetLocalUser() {
  try { store()?.removeItem(LOCAL_KEY); store()?.removeItem(`${LOCAL_KEY}:session`); } catch { /* nothing stored */ }
  localName = null; localSessionId = null;
}

/**
 * Sign this browser out of one account and no other: its device is revoked (free) and the key
 * forgotten, and a Google, GitHub or local sign-in that opens it is ended.
 */
export async function leaveAccount(account) {
  const dba = devices.get(account);
  if (dba) { await dba.revoke().catch(() => dba.forget().catch(() => {})); devices.delete(account); }
  if (providerHere()?.account === account || (account === acting && (mode === 'clerk' || mode === 'local'))) await endProvider();
  if (account === acting) { mode = null; device = null; acting = null; setTabAccount(''); }
}

/** Sign out of the account this tab acts as. */
export async function signOut() { await leaveAccount(acting); location.reload(); }

/** Sign out of every account here. */
export async function signOutEverywhere() {
  for (const account of [...devices.keys()]) await leaveAccount(account);
  await endProvider(); setTabAccount('');
  location.reload();
}

/**
 * Make this browser a device of the account it is signed in to: a non-extractable key in IndexedDB
 * and a credential for our own audience with dba:session. Call from a click handler (it opens the
 * approval popup, which the signed-in owner approves).
 * @param {string} name device name shown in the dashboard
 */
export async function enrollDashboardDevice(name) {
  const { audience } = await getConfig();
  const slot = await deviceSlot('enrolling');
  await slot.forget();
  await slot.enroll({ aud: [audience], grants: [{ actions: [SESSION_ACTION] }], device: { name, kind: 'browser' }, ...(acting ? { account: acting } : {}) });
  return settleDevice(slot);
}

/** Preload the SDK so a later click can open the approval popup without delay. */
export function preloadSdk() { sdk().catch(() => {}); }

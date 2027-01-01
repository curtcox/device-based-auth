/**
 * The accounts this browser has used (todo/right_account.md `^ra-remember`): which, how each signed
 * in, when, and at which sites. Kept in this browser's local storage and sent to no one. It lets a
 * page expect the account used here before, and say how to get into it. An account is added when it
 * is used (its dashboard opened, a request approved, a site signed in to), not when it signs in.
 */
const KEY = 'dba-accounts-here';
const OFF = 'dba-accounts-here:off';
/** Ids of the passkey gates that answered in this browser: no browser says beforehand whether it holds one. */
const PASSKEYS = 'dba-passkeys-here';
const MAX_PASSKEYS = 20;
const MAX_ACCOUNTS = 10;
const MAX_SITES = 20;

const ID = /^[A-Za-z0-9_:-]{1,128}$/;
const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const byLatest = (a, b) => b.used - a.used;

/** One stored entry with only what it should hold, or null. */
function clean(entry) {
  if (!ID.test(entry?.account ?? '') || !Number.isFinite(entry.used)) return null;
  const sites = Object.entries(entry.sites ?? {}).filter(([, at]) => Number.isFinite(at)).sort((a, b) => b[1] - a[1]).slice(0, MAX_SITES);
  return { account: entry.account, used: entry.used, provider: text(entry.provider, 100), device: entry.device === true, sites: Object.fromEntries(sites) };
}

/** Is this browser asked not to remember accounts? */
export function remembersAccounts() { try { return localStorage.getItem(OFF) === null; } catch { return false; } }

/** Every account used here, latest first. */
export function accountsHere() {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '[]').map(clean).filter(Boolean).sort(byLatest); } catch { return []; }
}

function save(accounts) {
  try {
    if (accounts.length) localStorage.setItem(KEY, JSON.stringify(accounts.sort(byLatest).slice(0, MAX_ACCOUNTS)));
    else localStorage.removeItem(KEY);
  } catch { /* private mode: nothing is remembered */ }
}

/**
 * This browser used an account.
 * @param {string} account
 * @param {{ provider?: string, device?: boolean, site?: string }} how provider: "GitHub, @name",
 *   when it signed in with one; device: it is one of the account's devices; site: signed in to it
 */
export function rememberAccount(account, { provider, device, site } = {}, now = Date.now()) {
  if (!remembersAccounts()) return;
  const all = accountsHere();
  const before = all.find(a => a.account === account);
  const entry = clean({ account, used: now, provider: provider || before?.provider, device: device || before?.device, sites: { ...before?.sites, ...(site ? { [site]: now } : {}) } });
  if (entry) save([entry, ...all.filter(a => a !== before)]);
}

export function forgetAccount(account) { save(accountsHere().filter(a => a.account !== account)); }

/** A site refused this account, so it is not the one to expect there. */
export function forgetSite(account, site) {
  save(accountsHere().map(a => (a.account === account ? { ...a, sites: Object.fromEntries(Object.entries(a.sites).filter(([name]) => name !== site)) } : a)));
}

/** Remember accounts here, or forget them all and stop. */
export function setRemembering(on) {
  try { if (on) localStorage.removeItem(OFF); else { localStorage.setItem(OFF, '1'); localStorage.removeItem(PASSKEYS); save([]); } } catch { /* private mode: nothing is remembered */ }
}

function passkeysHere() {
  try { return JSON.parse(localStorage.getItem(PASSKEYS) ?? '[]').filter(id => ID.test(id)); } catch { return []; }
}

/** Has this passkey gate answered in this browser before? */
export const passkeyAnswersHere = gate => passkeysHere().includes(gate);

/** A passkey gate answered in this browser, or (`here` false) did not. */
export function rememberPasskey(gate, here = true) {
  const others = passkeysHere().filter(id => id !== gate);
  try { localStorage.setItem(PASSKEYS, JSON.stringify((here && remembersAccounts() ? [gate, ...others] : others).slice(0, MAX_PASSKEYS))); } catch { /* private mode: nothing is remembered */ }
}

export const accountHere = account => accountsHere().find(a => a.account === account) ?? null;

/** The account last used at this site from here, or null. */
export const lastAt = (site, accounts = accountsHere()) => accounts.filter(a => a.sites[site]).sort((a, b) => b.sites[site] - a.sites[site])[0] ?? null;

/**
 * The account a sign-in here most likely means: one used here that the site suggests, the last one
 * at that site, or the last one.
 * @param {{ site?: string, hint?: string, among?: string[] | null, except?: string | null }} [what]
 *   among: only these can do what the page is for; except: the person just left this one
 */
export function likelyAccount({ site, hint, among, except } = {}) {
  const possible = accountsHere().filter(a => a.account !== except && (!among || among.includes(a.account)));
  return possible.find(a => a.account === hint) ?? lastAt(site, possible) ?? possible[0] ?? null;
}

/** How an account signed in here, in words, or ''. */
export function waysIn({ provider, device }) {
  return [provider, device ? 'this browser was one of its devices' : ''].filter(Boolean).join('; ');
}

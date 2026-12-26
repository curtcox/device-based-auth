/**
 * Which account this tab acts as, and which one the browser's Google or GitHub sign-in opens
 * (todo/right_account.md `^ra-several`). Both are only notes: the server compares the account on
 * every request, so one that is out of date gets a refusal and never another account.
 */
import { store } from './storage.js';

const TAB = 'dba-tab-account';
const PROVIDER = 'dba-provider-account';

/** The account this tab acts as; '' after leaving one without choosing the next; null in a new tab. */
export function tabAccount() { try { return sessionStorage.getItem(TAB); } catch { return null; } }
export function setTabAccount(account) { try { sessionStorage.setItem(TAB, account); } catch { /* private mode: this page only */ } }

/** { account, name } of the Google or GitHub sign-in open in this browser, as last seen, or null. It saves loading Clerk to say so. */
export function providerNote() {
  try { const { account, name } = JSON.parse(store()?.getItem(PROVIDER)); return typeof account === 'string' && account ? { account, name: String(name ?? '').slice(0, 100) } : null; } catch { return null; }
}
export function noteProvider(account, name) { try { store()?.setItem(PROVIDER, JSON.stringify({ account, name })); } catch { /* private mode: the list of accounts leaves it out */ } }
export function forgetProvider() { try { store()?.removeItem(PROVIDER); } catch { /* nothing stored */ } }

/**
 * Sign in with Google or GitHub in a browser that is one of the account's devices, to use that
 * sign-in once: the browser stays signed in as a device, and the sign-in is ended afterwards.
 * Signing in may take the whole page to Google or GitHub and back, so a note kept for this tab
 * (under `key`) lets the page finish when it returns.
 */
import { authMode, clerkSignInToken, endClerkSession } from './auth.js';

const TRIP_MS = 10 * 60000;
/** Every kind of trip this page knows: a new one ends those left unfinished, or two would claim one sign-in. */
const keys = new Set();
/** The trip that waits for a sign-in now. One whose window was closed goes on waiting, and must not take a later one's. */
let waiting = null;

export function signInTrip(key) {
  keys.add(key);
  const forget = () => { for (const known of keys) sessionStorage.removeItem(known); };
  const note = value => { try { if (value) { forget(); sessionStorage.setItem(key, String(value)); } else sessionStorage.removeItem(key); } catch { /* private mode: press the button again after returning */ } };
  return {
    /** The person may be about to leave the page. */
    begin: () => note(Date.now()),
    cancel: () => note(null),
    /** Did a trip bring the page here? */
    returning: () => { try { return authMode() === 'device' && Date.now() - Number(sessionStorage.getItem(key)) < TRIP_MS; } catch { return false; } },
    /**
     * Sign in (`fresh`), or pick up the sign-in on return, and hand `use` its session token.
     * @param {boolean} fresh
     * @param {(token: string, again: () => Promise<string>) => Promise<any>} use again: a newer
     *   token of the same sign-in, as one lasts a minute
     * @returns what `use` returns; undefined when another trip began meanwhile, and the sign-in is that one's
     */
    async take(fresh, use) {
      const mine = waiting = {};
      const token = await clerkSignInToken({ fresh });
      if (waiting !== mine) return undefined;
      note(null);
      try { return await use(token, () => clerkSignInToken({ fresh: false })); }
      finally { await endClerkSession().catch(() => {}); }
    }
  };
}

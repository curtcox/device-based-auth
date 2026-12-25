// Signing in with Google or GitHub in the browser tests, where the local server has only account names.
import { asLocal } from './helpers.js';

/**
 * A stand-in for Clerk, which signs people in with Google or GitHub: the page sees production's
 * configuration, and the local server sees `owner` (or what it returns, for someone who picks
 * another Google account the next time). A session starts stale; signing in makes it fresh. With
 * `opened` false that sign-in has no account until the page asks for one, as in production.
 * `provider` ('google' or 'github') is which of the two the person picks. With `devices` a request
 * signed by this browser's own device is that device's, whatever account the sign-in opens; without
 * it, it is answered as the recently signed-in `owner`.
 */
export async function googleSession(page, owner, { redirects = false, opened = true, provider, devices = false } = {}) {
  await page.route('**/api/public/config', async route => { const response = await route.fetch(); await route.fulfill({ response, json: { ...await response.json(), local: false, clerk_publishable_key: 'pk_test_stub' } }); });
  await page.route('https://cdn.jsdelivr.net/**', route => route.fulfill({ contentType: 'text/javascript', headers: { 'access-control-allow-origin': '*' }, body: `
    window.__internal_ClerkUICtor = class {};
    const state = () => localStorage.getItem('stub-session') ?? 'stale'; const listeners = [];
    window.Clerk ||= {
      load: async () => {}, get user() { return state() === 'out' ? null : { id: 'user_stub', primaryEmailAddress: { emailAddress: 'owner@example.com' }, externalAccounts: ${JSON.stringify(provider ? [{ provider: `oauth_${provider}`, username: 'owner-hub', emailAddress: 'owner@example.com' }] : [])} }; },
      session: { getToken: async () => state() }, addListener(f) { listeners.push(f); return () => { listeners.splice(listeners.indexOf(f), 1); }; },
      signOut: async () => { localStorage.setItem('stub-session', 'out'); for (const f of listeners) f({ user: null }); },
      openSignUp() { this.openSignIn(); },
      openSignIn() { localStorage.setItem('stub-session', 'fresh'); if (${redirects}) return location.reload(); for (const f of listeners) f({ user: this.user }); }
    };` }));
  const has = new Set();
  const asOwner = async route => {
    const name = typeof owner === 'function' ? owner() : owner;
    const headers = route.request().headers();
    if (!opened && headers.authorization?.startsWith('Bearer ') && !has.has(name)) {
      const expected = headers['dba-account'];
      if (expected && expected !== name) return route.fulfill({ status: 409, json: { error: 'Another account', code: 'account_mismatch', expected_account: expected, account: name } });
      if (route.request().method() !== 'POST' || !route.request().url().endsWith('/api/v1/account')) return route.fulfill({ status: 409, json: { error: 'No account', code: 'account_not_opened', account: name } });
      has.add(name);
    }
    if (devices && headers.authorization?.startsWith('DBA ')) return route.fallback();
    const session = headers.authorization?.replace('Bearer ', '');
    if (session) Object.assign(headers, asLocal(name), { authorization: asLocal(name).Authorization });
    const response = await route.fetch({ headers });
    const path = new URL(route.request().url()).pathname;
    const stale = { status: 'sign_in_again', confirmed_until: null, max_age_minutes: 10, gates: [], first_passkey: null, ways: { google_or_github: true, recovery_codes_left: 0, recovery_email: null } };
    const json = await response.json();
    if (session === 'stale' && path.endsWith('/enrollments/readiness') && json.confirmation) return route.fulfill({ response, json: { ...json, ready: false, needs: [{ need: 'confirmation' }], confirmation: stale } });
    if (session === 'stale' && path.endsWith('/session/confirmation')) return route.fulfill({ response, json: { ...json, ...stale } });
    return route.fulfill({ response, json });
  };
  await page.route('**/api/v1/**', asOwner);
  await page.route('**/oauth/authorize', asOwner);
}

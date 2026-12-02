/**
 * Redirect presets for clients registered by hand on the dashboard (STATUS B17 VX6, MS §10.1,
 * GO §11–§12, §15.4): the products that need an admin to paste a client id and secret, with where
 * each sends the code back. Data only; the dashboard offers these and `src/api/oauth-clients.js`
 * checks a chosen preset's redirects against them.
 *
 * `exact`: the redirect the product uses. `prefix`: the product shows the admin a redirect that
 * starts with this (it ends in an id of theirs), which they paste. `verified: false` marks
 * redirects taken from vendor documentation and not yet seen in a live registration
 * (docs/ops/live-checks.md); a wrong one fails at the vendor, never at DBA, since the admin can
 * fall back to `other`.
 */
export const CLIENT_PRESETS = Object.freeze([
  { id: 'teams-developer-portal', name: 'Microsoft Teams Developer Portal', vendor: 'Microsoft', use: 'Declarative agents and Teams apps (OAuth client registration)', exact: ['https://teams.microsoft.com/api/platform/v1.0/oAuthRedirect'], method: 'client_secret_post', verified: false },
  { id: 'copilot-studio', name: 'Copilot Studio (manual)', vendor: 'Microsoft', use: 'An MCP server added to a Copilot Studio agent with manual OAuth', prefix: 'https://global.consent.azure-apim.net/redirect/', method: 'client_secret_post', verified: false },
  { id: 'power-platform', name: 'Power Platform custom connector', vendor: 'Microsoft', use: 'Power Automate, Power Apps and Logic Apps connectors (OAuth 2.0 generic provider)', prefix: 'https://global.consent.azure-apim.net/redirect', method: 'client_secret_post', verified: false },
  { id: 'gemini-enterprise', name: 'Gemini Enterprise', vendor: 'Google', use: 'A custom MCP or agent connector in Gemini Enterprise', exact: ['https://vertexaisearch.cloud.google.com/oauth-redirect'], method: 'client_secret_post', verified: false },
  { id: 'looker-studio', name: 'Looker Studio community connector', vendor: 'Google', use: 'A Data Studio / Looker Studio connector built with Apps Script\'s OAuth2 library', prefix: 'https://script.google.com/macros/d/', suffix: '/usercallback', method: 'client_secret_post', verified: false },
  { id: 'firebase', name: 'Firebase Identity Platform (OIDC)', vendor: 'Google', use: 'Sign in with devicebasedauth.org in a Firebase or Identity Platform app (OIDC authorization code flow)', host_suffixes: ['.firebaseapp.com', '.web.app'], path: '/__/auth/handler', example: 'https://<project-id>.firebaseapp.com/__/auth/handler', method: 'client_secret_post', verified: false },
  { id: 'other', name: 'Other', vendor: null, use: 'Any other product that asks for a client id and secret', method: 'client_secret_post', verified: true }
]);

/** The preset with this id, or undefined. */
export const clientPreset = id => CLIENT_PRESETS.find(p => p.id === id);

/**
 * Does a (cleaned) redirect fit the preset? `other` takes any redirect /oauth/register would.
 */
export function presetAllows(preset, redirect) {
  if (preset.exact) return preset.exact.includes(redirect);
  if (preset.host_suffixes) {
    let url;
    try { url = new URL(redirect); } catch { return false; }
    if (url.protocol !== 'https:' || url.port || url.search || url.hash || url.pathname !== preset.path) return false;
    return preset.host_suffixes.some(s => url.hostname.endsWith(s) && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(url.hostname.slice(0, -s.length)));
  }
  if (preset.prefix) {
    if (!redirect.startsWith(preset.prefix)) return false;
    const rest = redirect.slice(preset.prefix.length);
    if (preset.suffix && !rest.endsWith(preset.suffix)) return false;
    let id = preset.suffix ? rest.slice(0, -preset.suffix.length) : rest;
    if (!preset.prefix.endsWith('/')) {
      if (id && !id.startsWith('/')) return false;
      id = id.slice(1);
    }
    // The product's own id: one path segment of URL-safe characters (or none, where the prefix
    // is itself a complete redirect), never a query or another path.
    return /^[A-Za-z0-9_-]{0,200}$/.test(id) && (Boolean(id) || !preset.prefix.endsWith('/'));
  }
  return true;
}

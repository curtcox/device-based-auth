/* global ScriptApp, PropertiesService, LockService, Utilities, UrlFetchApp */

/**
 * Call a DBA-protected site as the effective Google user (B17 VX5, B16 GO9).
 * Add this project as an Apps Script library with identifier DBA, or paste this file into your
 * project and use fetch(). Requires openid and script.external_request in appsscript.json.
 *
 * @param {string} url HTTPS URL on hashbin.org, cronly.org or subetha.us.
 * @param {Object} options UrlFetchApp options plus dba: {policy: 'wtp_…'}.
 * @return {HTTPResponse} The site's response, as with UrlFetchApp.fetch().
 */
// eslint-disable-next-line no-unused-vars -- Apps Script exports enumerable global functions.
function fetch(url, options) {
  const site = typeof url === 'string' && /^https:\/\/(hashbin\.org|cronly\.org|subetha\.us)(?:[/?][^\s#\\]*)?$/.exec(url);
  if (!site) throw error_('invalid_target', 'Use an HTTPS URL on hashbin.org, cronly.org or subetha.us, with no fragment');
  if (!options || !options.dba || Object.keys(options.dba).some(k => k !== 'policy') || !/^wtp_[0-9A-Z]{16}$/.test(options.dba.policy)) {
    throw error_('invalid_policy', 'Pass dba: {policy: "wtp_…"} with the trust policy created on DBA');
  }
  const headers = { ...options.headers };
  if (Object.keys(headers).some(k => k.toLowerCase() === 'authorization')) throw error_('authorization_not_allowed', 'DBA supplies Authorization itself');
  const bearer = bearer_(options.dba.policy, site[1]);
  const { dba: _dba, ...sent } = options;
  // A site's redirect must never send its bearer token to another host. Do not retry writes,
  // including after a 401: the caller decides whether an operation is safe to repeat.
  return UrlFetchApp.fetch(url, { ...sent, headers: { ...headers, Authorization: `Bearer ${bearer}` }, followRedirects: false, validateHttpsCertificates: true });
}

function bearer_(policy, audience) {
  const identity = ScriptApp.getIdentityToken();
  if (!identity) throw error_('google_authorization_required', 'Authorize this script with the openid scope first');
  const claims = googleClaims_(identity);
  // In a library, UserProperties belongs to the library, shared by all its including scripts.
  // ScriptApp belongs to the caller. Include both caller script id and effective user claims,
  // since a web app may execute as its owner rather than the person opening it.
  const key = `dba.workload.${digest_(JSON.stringify([ScriptApp.getScriptId(), claims.aud, claims.sub, policy, audience]))}`;
  const fingerprint = digest_(identity);
  const lock = LockService.getUserLock();
  if (!lock.tryLock(10000)) throw error_('token_busy', 'Another execution is exchanging this user\'s token; try again later');
  try {
    const store = PropertiesService.getUserProperties();
    let saved;
    try { saved = JSON.parse(store.getProperty(key) || 'null'); } catch { saved = null; }
    if (saved?.expires_at > Date.now() && typeof saved.access_token === 'string') return saved.access_token;
    if (saved?.identity === fingerprint) throw reusedToken_();
    const started = Date.now();
    const body = exchange_(identity, policy, audience);
    saveToken_(store, key, { body, started, fingerprint });
    return body.access_token;
  } finally { lock.releaseLock(); }
}

/** The claims of Google's ID token for the effective user, which must have sub, aud and exp. */
function googleClaims_(identity) {
  let claims;
  try { claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(identity.split('.')[1])).getDataAsString()); }
  catch { throw error_('invalid_google_token', 'Google did not return an ID token'); }
  if (typeof claims.sub !== 'string' || typeof claims.aud !== 'string' || !Number.isFinite(claims.exp)) throw error_('invalid_google_token', 'Google did not return an ID token with sub, aud and exp');
  return claims;
}

/** Exchange the Google ID token at DBA for a five-minute bearer token for `audience`. */
function exchange_(identity, policy, audience) {
  const response = UrlFetchApp.fetch('https://devicebasedauth.org/api/v1/workload/token', {
    method: 'post', contentType: 'application/json', followRedirects: false, validateHttpsCertificates: true, muteHttpExceptions: true,
    payload: JSON.stringify({ grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:id_token', subject_token: identity,
      requested_token_type: 'urn:ietf:params:oauth:token-type:access_token', policy, audience })
  });
  let body;
  try { body = JSON.parse(response.getContentText()); } catch { throw error_('exchange_failed', 'DBA did not return a token response'); }
  if (response.getResponseCode() !== 200) {
    if (body.code === 'token_replayed') throw reusedToken_();
    const code = typeof body.code === 'string' && /^[a-z_]{1,80}$/.test(body.code) ? body.code : 'exchange_failed';
    // Do not include arbitrary response bodies: they may contain tokens or user content.
    throw error_(code, `DBA refused the workload exchange (HTTP ${response.getResponseCode()}); check the policy and production feature flag`);
  }
  if (body.token_type !== 'Bearer' || body.audience !== audience || typeof body.access_token !== 'string' ||
      !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(body.access_token) ||
      !Number.isSafeInteger(body.expires_in) || body.expires_in < 1 || body.expires_in > 300) {
    throw error_('invalid_token_response', 'DBA did not return a five-minute bearer token for this site');
  }
  return body;
}

/**
 * Properties survive between invocations; CacheService can evict early, stranding a single-use
 * Google token. Keep a fingerprint after expiry so a repeated ID token fails locally until Google
 * replaces it, instead of repeatedly submitting it to DBA.
 */
function saveToken_(store, key, { body, started, fingerprint }) {
  const expiresAt = started + body.expires_in * 1000 - 5000;
  if (expiresAt <= Date.now()) throw error_('invalid_token_response', 'The token expired during exchange; no site request was sent');
  const record = JSON.stringify({ access_token: body.access_token, expires_at: expiresAt, identity: fingerprint });
  if (record.length > 8500) throw error_('token_too_large', 'Narrow the policy grants so its token fits in Apps Script UserProperties');
  store.setProperty(key, record);
}

function digest_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8).map(b => (b & 255).toString(16).padStart(2, '0')).join('');
}

function error_(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function reusedToken_() {
  return error_('google_token_reused', 'Google reused an already exchanged ID token; wait for Google to issue a fresh one. DBA bearer tokens last at most five minutes; do not retry this write automatically');
}

/**
 * Resolve a public hashbin.org alias to its canonical URL (B16 GO9 §12.2).
 * Public data only: custom Sheets functions run without user authorization and never send credentials.
 *
 * @param {string} alias Public hashbin.org alias name.
 * @return {string} Canonical https://hashbin.org/... URL.
 * @customfunction
 */
// eslint-disable-next-line no-unused-vars -- Apps Script exports enumerable global functions.
function HASHBIN_URL(alias) {
  const clean = typeof alias === 'string' ? alias.trim() : '';
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(clean)) throw error_('invalid_alias', 'Pass a public hashbin.org alias (letters, digits, ., _, -)');
  const response = UrlFetchApp.fetch(`https://hashbin.org/api/aliases/${encodeURIComponent(clean)}`, {
    method: 'get', followRedirects: false, validateHttpsCertificates: true, muteHttpExceptions: true
  });
  if (response.getResponseCode() !== 200) throw error_('not_found', `hashbin alias "${clean}" was not found or is not public`);
  let body;
  try { body = JSON.parse(response.getContentText()); } catch { throw error_('invalid_response', 'hashbin returned an unreadable response'); }
  const url = typeof body?.url === 'string' ? body.url : (typeof body?.cid === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(body.cid) ? `https://hashbin.org/${body.cid}` : '');
  if (!/^https:\/\/hashbin\.org\/[^\s#\\]+$/.test(url)) throw error_('invalid_response', 'hashbin did not return a canonical hashbin.org URL');
  return url;
}

/**
 * Return the next scheduled run time (ISO-8601 UTC) for a public cronly.org job (B16 GO9 §12.2).
 * Public data only: custom Sheets functions run without user authorization and never send credentials.
 *
 * @param {string} job Public cronly.org job id or slug.
 * @return {string} Next scheduled run timestamp (ISO-8601).
 * @customfunction
 */
// eslint-disable-next-line no-unused-vars -- Apps Script exports enumerable global functions.
function CRONLY_NEXT_RUN(job) {
  const clean = typeof job === 'string' ? job.trim() : '';
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(clean)) throw error_('invalid_job', 'Pass a public cronly.org job id or slug');
  const response = UrlFetchApp.fetch(`https://cronly.org/api/public/jobs/${encodeURIComponent(clean)}`, {
    method: 'get', followRedirects: false, validateHttpsCertificates: true, muteHttpExceptions: true
  });
  if (response.getResponseCode() !== 200) throw error_('not_found', `cronly job "${clean}" was not found or is not public`);
  let body;
  try { body = JSON.parse(response.getContentText()); } catch { throw error_('invalid_response', 'cronly returned an unreadable response'); }
  if (typeof body?.next_run !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(body.next_run)) {
    throw error_('invalid_response', 'cronly did not return a valid ISO-8601 next_run timestamp');
  }
  return body.next_run;
}

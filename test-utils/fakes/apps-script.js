/**
 * Synchronous Apps Script service shim (B17 VX14): runs the actual library and sample in V8's
 * vm with per-user property stores and a supplied UrlFetchApp implementation. It is not a live
 * Google check: ScriptApp, locks, properties and HTTPResponse must still be exercised on Google.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';

/** An Apps Script HTTPResponse with the methods used by the library and sample. */
export function appsScriptResponse(status, body) {
  return { getResponseCode: () => status, getContentText: () => typeof body === 'string' ? body : JSON.stringify(body) };
}

/**
 * Load the library and executable sample. `fetcher` must be synchronous like UrlFetchApp.fetch.
 * `properties` models this user's store at the library (shared by including scripts); supply
 * different maps for different active users. Script id and effective-user ID-token claims are
 * additional cache boundaries enforced by the library itself.
 */
export function appsScriptHarness({ identity, fetcher, scriptId = 'sample-script', properties = new Map(), now = () => Date.now(), canLock = true }) {
  const calls = []; let held = false;
  const context = createContext({
    ScriptApp: { getIdentityToken: () => typeof identity === 'function' ? identity() : identity, getScriptId: () => scriptId },
    PropertiesService: { getUserProperties: () => ({ getProperty: key => properties.get(key) ?? null, setProperty: (key, value) => properties.set(key, value) }) },
    LockService: { getUserLock: () => ({ tryLock: () => { if (!canLock || held) return false; held = true; return true; }, releaseLock: () => { held = false; } }) },
    Utilities: {
      base64DecodeWebSafe: text => [...Buffer.from(text, 'base64url')],
      newBlob: bytes => ({ getDataAsString: () => Buffer.from(bytes).toString('utf8') }),
      computeDigest: (_algorithm, text) => [...createHash('sha256').update(text).digest()],
      DigestAlgorithm: { SHA_256: 'SHA_256' }, Charset: { UTF_8: 'UTF_8' }
    },
    UrlFetchApp: { fetch: (url, options) => { calls.push({ url, options }); return fetcher(url, options); } },
    Date: class extends Date { static now() { return now(); } }
  });
  runInContext(readFileSync(new URL('../../packages/apps-script/dba.js', import.meta.url), 'utf8'), context);
  context.DBA = { fetch: context.fetch };
  runInContext(readFileSync(new URL('../../docs/samples/apps-script.js', import.meta.url), 'utf8'), context);
  return {
    fetch: context.fetch, notify: context.notifyFromScript,
    HASHBIN_URL: context.HASHBIN_URL, CRONLY_NEXT_RUN: context.CRONLY_NEXT_RUN,
    calls, properties, locked: () => held
  };
}

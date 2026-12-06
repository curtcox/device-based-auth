import { describe, expect, it } from 'vitest';
import { appsScriptHarness, appsScriptResponse } from '../../test-utils/fakes/apps-script.js';

const POLICY = 'wtp_0123456789ABCDEF';
const CLIENT = '123456789012.apps.googleusercontent.com';
const URL = 'https://subetha.us/@alice/builds';
const options = { dba: { policy: POLICY }, method: 'post', payload: 'hello' };
const identity = (patch = {}) => `eyJhbGciOiJSUzI1NiJ9.${Buffer.from(JSON.stringify({ aud: CLIENT, sub: '12345', exp: 2000000000, ...patch })).toString('base64url')}.signed`;
const answer = patch => ({ access_token: 'signed.bearer.token', token_type: 'Bearer', audience: 'subetha.us', expires_in: 300, ...patch });
function harness(over = {}) {
  return appsScriptHarness({ identity: identity(), fetcher: url => appsScriptResponse(200, url.includes('/workload/token') ? answer() : { id: 'published' }), ...over });
}

describe('DBA.fetch for Apps Script (B16 GO9)', () => {
  it('runs the documented notification with a cached five-minute site token and no redirects', () => {
    const runtime = harness();
    expect(runtime.notify(POLICY, '@alice/builds', 'Build finished')).toEqual({ id: 'published' });
    runtime.notify(POLICY, '@alice/builds', 'Another update');
    expect(runtime.calls).toHaveLength(3);
    const first = runtime.calls[0];
    expect(JSON.parse(first.options.payload)).toMatchObject({ subject_token: identity(), policy: POLICY, audience: 'subetha.us', requested_token_type: 'urn:ietf:params:oauth:token-type:access_token' });
    for (const sent of runtime.calls.slice(1)) {
      expect(sent.url).toBe(URL);
      expect(sent.options).toMatchObject({ followRedirects: false, validateHttpsCertificates: true, headers: { Authorization: 'Bearer signed.bearer.token' } });
      expect(sent.options).not.toHaveProperty('dba');
      expect(sent.options.payload).not.toContain(identity());
    }
    expect(runtime.locked()).toBe(false);
  });

  it('keeps separate records for caller scripts, effective users, policies and target sites', () => {
    const properties = new Map(); let exchanges = 0;
    const fetcher = (url, sent) => {
      if (url.includes('/workload/token')) { exchanges++; return appsScriptResponse(200, answer({ audience: JSON.parse(sent.payload).audience })); }
      return appsScriptResponse(200, {});
    };
    const one = harness({ properties, fetcher });
    one.fetch(URL, options);
    harness({ properties, fetcher }).fetch(URL, options); // Another invocation of the same script.
    expect(exchanges).toBe(1);
    harness({ properties, fetcher, scriptId: 'another-script' }).fetch(URL, options);
    harness({ properties, fetcher, identity: identity({ sub: '98765' }) }).fetch(URL, options);
    harness({ properties, fetcher, identity: identity({ aud: 'another-client' }) }).fetch(URL, options);
    one.fetch(URL, { dba: { policy: 'wtp_FEDCBA9876543210' } });
    one.fetch('https://cronly.org/api/jobs', options);
    expect(exchanges).toBe(6);
    expect(properties.size).toBe(6);
  });

  it('never re-exchanges an already used Google token after expiry; a fresh ID token allows a new exchange', () => {
    let now = 1800000000000; let jwt = identity();
    const runtime = harness({ now: () => now, identity: () => jwt });
    runtime.fetch(URL, options);
    now += 296000;
    expect(() => runtime.fetch(URL, options)).toThrow(expect.objectContaining({ code: 'google_token_reused' }));
    expect(runtime.calls).toHaveLength(2);
    jwt = identity({ iat: 1800000296 });
    runtime.fetch(URL, options);
    expect(runtime.calls).toHaveLength(4);
  });

  for (const url of ['http://subetha.us/x', 'https://subetha.us.evil/x', 'https://subetha.us@evil/x', 'https://subetha.us:443/x', 'https://subetha.us/x#secret', 'https://subetha.us/\\evil', 'https://evil/x', 'https://devicebasedauth.org/api/v1/keys']) {
    it(`refuses credentials to ${url}`, () => {
      const runtime = harness();
      expect(() => runtime.fetch(url, options)).toThrow(expect.objectContaining({ code: 'invalid_target' }));
      expect(runtime.calls).toHaveLength(0);
    });
  }

  it('does not let options weaken HTTPS or redirect protections or override authentication', () => {
    const runtime = harness();
    expect(() => runtime.fetch(URL, { ...options, headers: { aUtHoRiZaTiOn: 'secret' } })).toThrow(expect.objectContaining({ code: 'authorization_not_allowed' }));
    runtime.fetch(URL, { ...options, followRedirects: true, validateHttpsCertificates: false, headers: { 'Idempotency-Key': 'abc' }, muteHttpExceptions: true });
    expect(runtime.calls[1].options).toMatchObject({ followRedirects: false, validateHttpsCertificates: true, muteHttpExceptions: true, headers: { 'Idempotency-Key': 'abc' } });
  });

  it('fails without openid authorization, a valid policy or a lock, before any network call', () => {
    for (const [over, opts, code] of [
      [{ identity: null }, options, 'google_authorization_required'],
      [{ identity: 'not-a-jwt' }, options, 'invalid_google_token'],
      [{}, {}, 'invalid_policy'],
      [{}, { dba: { policy: POLICY, issuer: 'https://evil' } }, 'invalid_policy'],
      [{ canLock: false }, options, 'token_busy']
    ]) {
      const runtime = harness(over);
      expect(() => runtime.fetch(URL, opts)).toThrow(expect.objectContaining({ code }));
      expect(runtime.calls).toHaveLength(0);
    }
  });

  it('does not log vendor bodies, follow exchange redirects or retry an exchange refusal', () => {
    for (const [status, body, code] of [
      [409, { code: 'token_replayed', error: identity() }, 'google_token_reused'],
      [402, { code: 'insufficient_balance', error: identity() }, 'insufficient_balance'],
      [302, '<html>redirect</html>', 'exchange_failed'],
      [503, { code: identity() }, 'exchange_failed']
    ]) {
      const runtime = harness({ fetcher: () => appsScriptResponse(status, body) });
      let error;
      try { runtime.fetch(URL, options); } catch (caught) { error = caught; }
      expect(error.code).toBe(code);
      expect(error.message).not.toContain(identity());
      expect(runtime.calls).toHaveLength(1);
      expect(runtime.calls[0].options).toMatchObject({ followRedirects: false, validateHttpsCertificates: true });
      expect(runtime.properties.size).toBe(0);
      expect(runtime.locked()).toBe(false);
    }
  });

  it('refuses malformed, overlong or stale token responses and never sends a site request', () => {
    for (const patch of [{ token_type: 'DPoP' }, { audience: 'cronly.org' }, { expires_in: 301 }, { expires_in: 1 }, { access_token: 'not-jwt' }, { access_token: `${'a'.repeat(8500)}.b.c` }]) {
      const runtime = harness({ fetcher: () => appsScriptResponse(200, answer(patch)) });
      expect(() => runtime.fetch(URL, options)).toThrow();
      expect(runtime.calls).toHaveLength(1);
      expect(runtime.properties.size).toBe(0);
      expect(runtime.locked()).toBe(false);
    }
  });

  it('does not retry a site write after a refusal and returns its native HTTPResponse', () => {
    const refused = appsScriptResponse(401, { code: 'revoked' });
    const runtime = harness({ fetcher: url => url.includes('/workload/token') ? appsScriptResponse(200, answer()) : refused });
    expect(runtime.fetch(URL, { ...options, muteHttpExceptions: true })).toBe(refused);
    expect(runtime.calls).toHaveLength(2);
  });

  it('resolves public HASHBIN_URL and CRONLY_NEXT_RUN Sheets custom functions without user authorization', () => {
    const runtime = harness({
      identity: null,
      fetcher: url => {
        if (url === 'https://hashbin.org/api/aliases/release-notes') return appsScriptResponse(200, { cid: 'cid_abcdef123456' });
        if (url === 'https://cronly.org/api/public/jobs/nightly-build') return appsScriptResponse(200, { next_run: '2026-12-07T00:00:00Z' });
        return appsScriptResponse(404, { error: 'not found' });
      }
    });
    expect(runtime.HASHBIN_URL('release-notes')).toBe('https://hashbin.org/cid_abcdef123456');
    expect(runtime.CRONLY_NEXT_RUN('nightly-build')).toBe('2026-12-07T00:00:00Z');
    for (const sent of runtime.calls) {
      expect(sent.options.headers).toBeUndefined();
      expect(sent.options).toMatchObject({ followRedirects: false, validateHttpsCertificates: true });
    }
    expect(() => runtime.HASHBIN_URL('../evil')).toThrow(expect.objectContaining({ code: 'invalid_alias' }));
    expect(() => runtime.CRONLY_NEXT_RUN('private-job')).toThrow(expect.objectContaining({ code: 'not_found' }));
  });
});

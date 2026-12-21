import { describe, it, expect } from 'vitest';
import { LIMITS, messageSize, checkBinding, checkConnect, covers, checkRequest, filterResponseHeaders, frameError, ERRORS } from './policy.js';
import { parseAppOrigin, isSharedOrigin, audienceOrigin } from './origins.js';

const grant = (extra = {}) => ({ audience: 'cronly.org', actions: ['cronly:read', 'cronly:run'], resources: ['job:pages--*'], limits: { spend_usd_per_month: 2 }, ...extra });

describe('frame origins (spec/frame.md §3, §8)', () => {
  it('accepts https and loopback http origins only', () => {
    expect(parseAppOrigin('https://app.example')).toEqual({ origin: 'https://app.example', development: false });
    for (const dev of ['http://localhost:3000', 'http://127.0.0.1:8789', 'http://[::1]:9000', 'http://localhost']) expect(parseAppOrigin(dev)?.development, dev).toBe(true);
    for (const bad of ['null', 'http://app.example', 'file:///x', 'https://app.example/', 'https://u:p@app.example', 'chrome-extension://abc', '', undefined, 42]) expect(parseAppOrigin(bad), String(bad)).toBe(null);
  });

  it('marks hosts that serve many apps from one origin as shared', () => {
    expect(isSharedOrigin('https://curtcox.github.io')).toBe(true);
    expect(isSharedOrigin('https://someone.gitlab.io')).toBe(true);
    expect(isSharedOrigin('https://contoso.sharepoint.com')).toBe(true);
    expect(isSharedOrigin('https://n-abc123-0lu-script.googleusercontent.com')).toBe(true);
    expect(isSharedOrigin('https://sharepoint.com.example')).toBe(false);
    expect(isSharedOrigin('https://github.io.example.com')).toBe(false);
    expect(isSharedOrigin('https://app.example')).toBe(false);
  });

  it('maps an audience to its registered origin', () => {
    expect(audienceOrigin('cronly.org')).toBe('https://cronly.org');
    expect(audienceOrigin('localhost:8790')).toBe('http://localhost:8790');
    expect(audienceOrigin('app.localhost')).toBe('http://app.localhost');
  });
});

describe('frame binding (§3)', () => {
  const parent = {}; const self = {}; const port = { close() {} };
  const event = (origin, extra = {}) => ({ source: parent, origin, data: { dba: 'frame', v: 1 }, ports: [port], ...extra });

  it('binds to the parent origin from the first handshake', () => {
    expect(checkBinding(event('https://app.example'), { parent, self })).toEqual({ port, embedder: { origin: 'https://app.example', development: false } });
    expect(checkBinding(event('http://127.0.0.1:8789'), { parent, self, ancestorOrigins: ['http://127.0.0.1:8789'] }).embedder.development).toBe(true);
  });

  it('ignores messages that are not the parent\'s handshake', () => {
    expect(checkBinding(event('https://app.example', { source: {} }), { parent, self })).toBe(null);
    expect(checkBinding(event('https://app.example', { data: { dba: 'frame', v: 2 } }), { parent, self })).toBe(null);
    expect(checkBinding(event('https://app.example'), { parent: self, self })).toBe(null);
  });

  it('refuses opaque, non-https and mismatched ancestor origins', () => {
    for (const origin of ['null', 'http://app.example', 'data:']) expect(checkBinding(event(origin), { parent, self })).toEqual({ refused: true, port });
    expect(checkBinding(event('https://app.example'), { parent, self, ancestorOrigins: ['https://evil.example'] })).toEqual({ refused: true, port });
    expect(checkBinding(event('https://app.example', { ports: [] }), { parent, self })).toEqual({ refused: true, port: null });
  });
});

describe('frame limits (§4)', () => {
  it('measures messages and refuses past 1 MiB, deep nesting and odd values', () => {
    expect(messageSize({ type: 'hello' })).toBeLessThan(100);
    expect(messageSize({ type: 'request', body: 'x'.repeat(LIMITS.message) })).toBeGreaterThan(LIMITS.message);
    expect(messageSize({ body: new Uint8Array(LIMITS.message + 1) })).toBeGreaterThan(LIMITS.message);
    let deep = {}; for (let i = 0; i < 40; i++) deep = { deep };
    expect(messageSize(deep)).toBe(Infinity);
    expect(messageSize({ f: () => 1 })).toBe(Infinity);
  });

  it('has fixed error text that never echoes input', () => {
    expect(frameError('aborted', 'r1')).toEqual({ type: 'error', id: 'r1', code: 'aborted', message: ERRORS.aborted });
    expect(Object.keys(ERRORS).sort()).toEqual(['aborted', 'consent_declined', 'enrollment_expired', 'forbidden_action', 'forbidden_destination', 'forbidden_header', 'gate_denied', 'gate_mismatch', 'gate_not_found', 'gate_timeout', 'invalid_confirm', 'invalid_manifest', 'limit_exceeded', 'network_error', 'not_connected', 'response_too_large', 'revoked', 'storage_unavailable', 'unknown_type']);
  });
});

describe('requested grants (§6.1)', () => {
  it('turns requested grants into credential grants and audiences', () => {
    expect(checkConnect([grant(), { audience: 'subetha.us', actions: ['subetha:publish', 'subetha:subscribe', 'subetha:notify'], resources: ['@me/pages_*'], limits: { spend_usd_per_month: 1 } }])).toEqual({
      aud: ['cronly.org', 'subetha.us'],
      grants: [{ actions: ['cronly:read', 'cronly:run'], resources: ['job:pages--*'], limits: { spend_usd_per_month: 2 } }, { actions: ['subetha:publish', 'subetha:subscribe', 'subetha:notify'], resources: ['@me/pages_*'], limits: { spend_usd_per_month: 1 } }]
    });
  });

  it('refuses session, secret, devicebasedauth.org and wildcard actions', () => {
    for (const actions of [['cronly:session'], ['subetha:session'], ['hashbin:session'], ['cronly:secrets:write'], ['cronly:*'], ['dba:credentials:issue']]) expect(checkConnect([grant({ actions })]).code, actions[0]).toBe('forbidden_action');
    expect(checkConnect([grant({ audience: 'devicebasedauth.org', actions: ['cronly:read'] })]).code).toBe('forbidden_action');
  });

  it('refuses constraints only the person may add, a missing spend cap, and malformed grants', () => {
    for (const extra of [{ when: { days: ['mon'] } }, { where: { source: 'network', countries: ['US'] } }, { net: {} }, { require: {} }, { limits: undefined }, { limits: { uses: { count: 1, per: 'day' } } }, { limits: { spend_usd_per_month: -1 } }, { actions: [7] }]) {
      expect(checkConnect([grant(extra)]).code, JSON.stringify(extra)).toBe('forbidden_action');
    }
  });

  it('enforces the grant, action and resource counts', () => {
    expect(checkConnect([]).code).toBe('limit_exceeded');
    expect(checkConnect('x').code).toBe('limit_exceeded');
    expect(checkConnect(Array.from({ length: 17 }, () => grant())).code).toBe('limit_exceeded');
    expect(checkConnect([grant({ actions: Array.from({ length: 17 }, (_, i) => `cronly:a${i}`) })]).code).toBe('limit_exceeded');
    expect(checkConnect([grant({ actions: [] })]).code).toBe('limit_exceeded');
  });
});

describe('reuse (§6.2)', () => {
  const now = 1_000_000;
  const payload = { exp: now + 3600, aud: ['cronly.org', 'subetha.us'], grants: [{ actions: ['cronly:read', 'cronly:run'], resources: ['job:pages--*'], limits: { spend_usd_per_month: 2 }, when: { days: ['mon'] } }] };
  const wanted = grants => checkConnect(grants);

  it('reuses a credential that covers the same or narrower grants', () => {
    expect(covers(payload, wanted([grant()]), now)).toBe(true);
    expect(covers(payload, wanted([grant({ actions: ['cronly:read'], resources: ['job:pages--report'], limits: { spend_usd_per_month: 1 } })]), now)).toBe(true);
  });

  it('asks again for wider actions, resources or spend, another audience, or an expired credential', () => {
    expect(covers(payload, wanted([grant({ actions: ['cronly:change'] })]), now)).toBe(false);
    expect(covers(payload, wanted([grant({ resources: ['job:*'] })]), now)).toBe(false);
    expect(covers(payload, wanted([grant({ resources: undefined })]), now)).toBe(false);
    expect(covers(payload, wanted([grant({ limits: { spend_usd_per_month: 3 } })]), now)).toBe(false);
    expect(covers({ ...payload, aud: ['subetha.us'] }, wanted([grant()]), now)).toBe(false);
    expect(covers({ ...payload, exp: now }, wanted([grant()]), now)).toBe(false);
    expect(covers(null, wanted([grant()]), now)).toBe(false);
  });
});

describe('request policy (§5.1)', () => {
  const payload = { aud: ['cronly.org', 'subetha.us', 'devicebasedauth.org', 'localhost:8790'] };
  const ctx = { payload, selfOrigin: 'https://devicebasedauth.org' };
  const req = (extra = {}) => ({ type: 'request', id: 'r1', method: 'POST', url: 'https://cronly.org/api/jobs', headers: { 'Content-Type': 'application/json' }, body: '{}', ...extra });

  it('allows the registered origins of the credential\'s audiences', () => {
    expect(checkRequest(req(), ctx)).toEqual({ url: 'https://cronly.org/api/jobs', method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(checkRequest(req({ url: 'https://subetha.us/v1/topics?x=1', method: 'get', body: undefined, headers: { Accept: 'application/x-ndjson', 'Last-Event-ID': '9', 'X-Dry-Run': '1', 'If-None-Match': '"e"', 'Idempotency-Key': 'k' } }), ctx).method).toBe('GET');
  });

  it('refuses other origins, devicebasedauth.org, credentials in URLs, plain http and other methods', () => {
    for (const url of ['https://evil.example/', 'https://cronly.org.evil.example/', 'https://api.cronly.org/', 'http://cronly.org/', 'https://user:pw@cronly.org/', 'https://devicebasedauth.org/api/v1/account', 'not a url', 'http://localhost:8790/x']) {
      expect(checkRequest(req({ url }), ctx).code, url).toBe('forbidden_destination');
    }
    for (const method of ['HEAD', 'OPTIONS', 'CONNECT', 'TRACE', 7]) expect(checkRequest(req({ method }), ctx).code, String(method)).toBe('forbidden_destination');
    expect(checkRequest(req(), { ...ctx, payload: { aud: ['subetha.us'] } }).code).toBe('forbidden_destination');
    expect(checkRequest(req({ method: 'GET' }), ctx).code).toBe('forbidden_destination');
  });

  it('lets development embedders reach loopback audiences', () => {
    expect(checkRequest(req({ url: 'http://localhost:8790/echo' }), { ...ctx, development: true }).url).toBe('http://localhost:8790/echo');
  });

  it('allows only the listed request headers', () => {
    for (const name of ['Authorization', 'DPoP', 'DBA-Confirmation', 'Cookie', 'Origin', 'X-Other']) expect(checkRequest(req({ headers: { [name]: 'x' } }), ctx).code, name).toBe('forbidden_header');
    expect(checkRequest(req({ headers: { Accept: 'a\r\nCookie: x' } }), ctx).code).toBe('forbidden_header');
    expect(checkRequest(req({ headers: [['Accept', 'x']] }), ctx).code).toBe('forbidden_header');
    // 17 spellings of "accept" (header names are case-insensitive, object keys are not).
    const spellings = Array.from({ length: 17 }, (_, i) => [...'accept'].map((c, j) => (i >> j) & 1 ? c.toUpperCase() : c).join(''));
    expect(checkRequest(req({ headers: Object.fromEntries(spellings.map(name => [name, 'x'])) }), ctx).code).toBe('limit_exceeded');
  });

  it('limits the request body to 1 MiB', () => {
    expect(checkRequest(req({ body: new Uint8Array(LIMITS.requestBody) }), ctx).body.byteLength).toBe(LIMITS.requestBody);
    expect(checkRequest(req({ body: new Uint8Array(LIMITS.requestBody + 1) }), ctx).code).toBe('limit_exceeded');
    expect(checkRequest(req({ body: 'é'.repeat(LIMITS.requestBody / 2 + 1) }), ctx).code).toBe('limit_exceeded');
    expect(checkRequest(req({ body: { json: true } }), ctx).code).toBe('forbidden_destination');
  });
});

describe('response headers (§5.2)', () => {
  it('passes what the browser shows the frame except nonces, challenges and cookies', () => {
    const headers = new Headers({ 'Content-Type': 'application/json', 'Content-Length': '2', ETag: '"1"', 'Retry-After': '3', 'x-cost-micros': '40', 'DPoP-Nonce': 'n', 'WWW-Authenticate': 'DPoP', 'Set-Cookie': 'a=b' });
    expect(filterResponseHeaders(headers)).toEqual({ 'content-type': 'application/json', 'content-length': '2', etag: '"1"', 'retry-after': '3', 'x-cost-micros': '40' });
  });
});

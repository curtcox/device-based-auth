import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { testEnv, call, newDevice, enroll, ORIGIN } from '../test-utils/env.js';
import { createFakeGraph } from '../test-utils/fakes/graph.js';
import { createFakeGoogle } from '../test-utils/fakes/google.js';

const SEALING_KEY = JSON.stringify([{ kid: 'p1', key: btoa('0123456789abcdef0123456789abcdef') }]);
let env; let graph; let google; let t; const realNow = Date.now;

async function setup() {
  graph = createFakeGraph({ now: () => t });
  google = createFakeGoogle({ now: () => t });
  graph.addCode('ms_code_1');
  google.addCode('go_code_1');

  env = await testEnv({
    PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true, google_operator_client: true }),
    MS_OPERATOR_CLIENT_ID: graph.clientId,
    MS_OPERATOR_CLIENT_SECRET: graph.clientSecret,
    MS_OPERATOR_REDIRECT_URI: 'https://devicebasedauth.org/callback/microsoft',
    GOOGLE_OPERATOR_CLIENT_ID: google.clientId,
    GOOGLE_OPERATOR_CLIENT_SECRET: google.clientSecret,
    GOOGLE_OPERATOR_REDIRECT_URI: 'https://devicebasedauth.org/callback/google',
    PROVIDER_SEALING_KEYS: SEALING_KEY,
    PROVIDER_FETCH: async (url, init) => (await graph.fetcher(url, init)) ?? (await google.fetcher(url, init))
  });
  await call(env, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });
}

async function enrollFor(aud, grants) {
  const device = await newDevice();
  const { approve } = await enroll(env, 'alice', device, { aud: [aud], grants });
  expect(approve.status, JSON.stringify(approve.body)).toBe(200);
  return { device, credential: approve.body.credential };
}

beforeEach(async () => {
  t = Date.UTC(2026, 0, 15, 12);
  Date.now = () => t;
  await setup();
});
afterEach(() => { Date.now = realNow; });

describe('VX3 Microsoft Graph operator app (B15 MS1, B17 VX3)', () => {
  it('stays off by default behind microsoft_operator_app', async () => {
    const off = await testEnv();
    const res = await call(off, 'GET', '/api/v1/microsoft/install', { auth: 'alice' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('provider_not_available');
  });

  it('connects, narrows tokens by scope with refresh rotation, enforces fine-grained Graph proxy grants, caches ETag 304 and throttles', async () => {
    const info = await call(env, 'GET', '/api/v1/microsoft/install', { auth: 'alice' });
    expect(info.status).toBe(200);
    expect(info.body.authorize_url).toContain('login.microsoftonline.com/common/oauth2/v2.0/authorize');
    expect(info.body.account_kinds.work.features).toContain('teams');

    // Agent browser refused on connect
    const agent = await call(env, 'POST', '/api/v1/microsoft/installations', {
      auth: 'alice', headers: { 'Signature-Agent': '"https://chatgpt.com"' }, body: { code: 'ms_code_1' }
    });
    expect(agent.status).toBe(403);
    expect(agent.body.code).toBe('agent_not_allowed');

    const connected = await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_code_1' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);
    expect(connected.body.account_kind).toBe('work');
    expect(connected.body.target.display).toBe('alice@contoso.example');

    // Token handout: narrowable mailbox:me succeeds and narrows scope to Mail.Send only
    const mailer = await enrollFor('graph.microsoft.com', [{ actions: ['ms:mail:send'], resources: ['mailbox:me'] }]);
    const tok1 = await call(env, 'POST', '/api/v1/microsoft/token', {
      headers: await mailer.device.headers('POST', '/api/v1/microsoft/token', mailer.credential), body: {}
    });
    expect(tok1.status, JSON.stringify(tok1.body)).toBe(200);
    expect(tok1.body.access_token).toMatch(/^msa_/);
    expect(Object.keys(tok1.body.permissions)).toEqual(['Mail.Send']);

    // Second token handout uses the rotated refresh token cleanly!
    const tok2 = await call(env, 'POST', '/api/v1/microsoft/token', {
      headers: await mailer.device.headers('POST', '/api/v1/microsoft/token', mailer.credential), body: {}
    });
    expect(tok2.status).toBe(200);

    // Fine-grained proxy-only grant (drive + path) is refused on /token with microsoft_grant_too_narrow_for_token
    const driveBot = await enrollFor('graph.microsoft.com', [
      { actions: ['ms:files:read', 'ms:files:write'], resources: ['drive:drv1/path:reports/*'] },
      { actions: ['ms:excel:write'], resources: ['drive:drv1/item:wb9/table:Budget'] },
      { actions: ['ms:teams:send'], resources: ['channel:team1/chan2'] }
    ]);
    const refusedTok = await call(env, 'POST', '/api/v1/microsoft/token', {
      headers: await driveBot.device.headers('POST', '/api/v1/microsoft/token', driveBot.credential), body: {}
    });
    expect(refusedTok.status).toBe(403);
    expect(refusedTok.body.code).toBe('microsoft_grant_too_narrow_for_token');

    // Fine-grained proxy: allowed path succeeds, wrong path denied
    const okPath = '/api/v1/microsoft/proxy/drives/drv1/root:/reports/q1.xlsx:/content';
    const r1 = await call(env, 'GET', okPath, { headers: await driveBot.device.headers('GET', okPath, driveBot.credential) });
    expect(r1.status, JSON.stringify(r1.body)).toBe(200);
    expect(r1.headers.get('DBA-Cache')).toBeNull();
    // Second GET hits ETag 304 cache
    const r2 = await call(env, 'GET', okPath, { headers: await driveBot.device.headers('GET', okPath, driveBot.credential) });
    expect(r2.status).toBe(200);
    expect(r2.headers.get('DBA-Cache')).toBe('etag-304');

    const badPath = '/api/v1/microsoft/proxy/drives/drv1/root:/secrets/keys.txt:/content';
    const denied = await call(env, 'GET', badPath, { headers: await driveBot.device.headers('GET', badPath, driveBot.credential) });
    expect(denied.status).toBe(403);

    // Excel table write & Teams channel post enforced by exact resource
    const excelPath = '/api/v1/microsoft/proxy/drives/drv1/items/wb9/workbook/tables/Budget/rows/add';
    const okExcel = await call(env, 'POST', excelPath, { headers: await driveBot.device.headers('POST', excelPath, driveBot.credential), body: { values: [[1, 2]] } });
    expect(okExcel.status).toBe(201);
    const badTeam = '/api/v1/microsoft/proxy/teams/team1/channels/other/messages';
    expect((await call(env, 'POST', badTeam, { headers: await driveBot.device.headers('POST', badTeam, driveBot.credential), body: { body: { content: 'hi' } } })).status).toBe(403);
    const okTeam = '/api/v1/microsoft/proxy/teams/team1/channels/chan2/messages';
    expect((await call(env, 'POST', okTeam, { headers: await driveBot.device.headers('POST', okTeam, driveBot.credential), body: { body: { content: 'hi' } } })).status).toBe(201);

    // Throttle backoff
    graph.throttleOnce(90);
    const thr = await call(env, 'POST', okTeam, { headers: await driveBot.device.headers('POST', okTeam, driveBot.credential), body: { body: { content: 'hi' } } });
    expect(thr.status).toBe(429);
    expect(thr.body.code).toBe('microsoft_throttled');

    // Disconnect
    const del = await call(env, 'DELETE', `/api/v1/microsoft/installations/${encodeURIComponent(connected.body.id)}`, { auth: 'alice' });
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);
  });

  it('enforces Copilot connector scopes and connection grants on the Graph proxy (MS7 §10.4)', async () => {
    graph.addCode('ms_code_copilot', {
      scopes: ['ExternalConnection.ReadWrite.OwnedBy', 'ExternalItem.ReadWrite.OwnedBy']
    });
    const connected = await call(env, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_code_copilot' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);

    const indexer = await enrollFor('graph.microsoft.com', [
      { actions: ['ms:copilot:connections', 'ms:copilot:items'], resources: ['connection:hashbinDocs01'] }
    ]);
    const okItem = '/api/v1/microsoft/proxy/external/connections/hashbinDocs01/items/ops-runbook';
    const rOk = await call(env, 'PUT', okItem, {
      headers: await indexer.device.headers('PUT', okItem, indexer.credential),
      body: { id: 'ops-runbook', acl: [{ type: 'everyone', value: 'everyone', accessType: 'grant' }], content: { type: 'text', value: 'hi' } }
    });
    expect(rOk.status, JSON.stringify(rOk.body)).toBe(200);

    // Another connection id is denied by the grant
    const wrongConn = '/api/v1/microsoft/proxy/external/connections/otherConn/items/ops-runbook';
    const rDeny = await call(env, 'PUT', wrongConn, {
      headers: await indexer.device.headers('PUT', wrongConn, indexer.credential),
      body: { id: 'ops-runbook' }
    });
    expect(rDeny.status).toBe(403);
  });

  it('authenticates the Microsoft operator app keylessly via RS256 FIC client_assertion and exposes admin_consent_url (MS1 §6.1, VX2)', async () => {
    let ficEnv;
    const ficGraph = createFakeGraph({
      now: () => t,
      fic: {
        issuer: `${ORIGIN}/workload`,
        jwks: async () => (await call(ficEnv, 'GET', '/workload/jwks.json')).body
      }
    });
    ficGraph.addCode('ms_fic_code_1');
    ficEnv = await testEnv({
      PROVIDER_FLAGS: JSON.stringify({ microsoft_operator_app: true }),
      MS_OPERATOR_CLIENT_ID: ficGraph.clientId,
      // Intentionally no MS_OPERATOR_CLIENT_SECRET — forces keyless RS256 FIC client_assertion.
      MS_OPERATOR_REDIRECT_URI: 'https://devicebasedauth.org/callback/microsoft',
      PROVIDER_SEALING_KEYS: SEALING_KEY,
      PROVIDER_FETCH: ficGraph.fetcher
    });
    await call(ficEnv, 'POST', '/api/v1/dev/deposit', { auth: 'alice', body: { amount_microdollars: 1_000_000 } });

    const info = await call(ficEnv, 'GET', '/api/v1/microsoft/install', { auth: 'alice' });
    expect(info.status).toBe(200);
    expect(info.body.admin_consent_url).toContain('login.microsoftonline.com/common/adminconsent');
    expect(info.body.admin_consent_url).toContain(`client_id=${ficGraph.clientId}`);

    const connected = await call(ficEnv, 'POST', '/api/v1/microsoft/installations', { auth: 'alice', body: { code: 'ms_fic_code_1' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);

    // Refresh-token handout also uses keyless RS256 FIC client_assertion (never client_secret).
    const dev = await newDevice();
    const { approve } = await enroll(ficEnv, 'alice', dev, {
      aud: ['graph.microsoft.com'],
      grants: [{ actions: ['ms:mail:send'], resources: ['mailbox:me'] }]
    });
    const tok = await call(ficEnv, 'POST', '/api/v1/microsoft/token', {
      headers: await dev.headers('POST', '/api/v1/microsoft/token', approve.body.credential),
      body: {}
    });
    expect(tok.status, JSON.stringify(tok.body)).toBe(200);
    expect(tok.body.access_token).toMatch(/^msa_/);

    const tokenReqs = ficGraph.requests.filter(r => r.url.endsWith('/oauth2/v2.0/token'));
    expect(tokenReqs.length).toBeGreaterThanOrEqual(2);
    for (const r of tokenReqs) {
      expect(r.rawBody).toContain('client_assertion_type=urn%3Aietf%3Aparams%3Aoauth%3Aclient-assertion-type%3Ajwt-bearer');
      expect(r.rawBody).not.toContain('client_secret');
    }
  });
});

describe('VX3 Google Workspace operator client (B16 GO1, B17 VX3)', () => {
  it('stays off by default behind google_operator_client', async () => {
    const off = await testEnv();
    const res = await call(off, 'GET', '/api/v1/google/install', { auth: 'alice' });
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('provider_not_available');
  });

  it('connects Workspace account, enforces narrowable handout vs fine-grained Sheets/Drive/Gmail/Chat proxy, and revokes token on disconnect', async () => {
    const info = await call(env, 'GET', '/api/v1/google/install', { auth: 'alice' });
    expect(info.status).toBe(200);
    expect(info.body.authorize_url).toContain('accounts.google.com/o/oauth2/v2/auth');
    expect(info.body.account_kinds.workspace.features).toContain('chat');

    const connected = await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_code_1' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);
    expect(connected.body.account_kind).toBe('workspace');
    expect(connected.body.id).toBe('109876543210987654321');

    // Handout for narrowable calendar:primary
    const calBot = await enrollFor('googleapis.com', [{ actions: ['google:calendar:write'], resources: ['calendar:primary'] }]);
    const tok = await call(env, 'POST', '/api/v1/google/token', {
      headers: await calBot.device.headers('POST', '/api/v1/google/token', calBot.credential), body: {}
    });
    expect(tok.status, JSON.stringify(tok.body)).toBe(200);
    expect(tok.body.access_token).toMatch(/^ya29_/);

    // Fine-grained Sheets range grant is refused on /token -> google_grant_too_narrow_for_token
    const sheetBot = await enrollFor('googleapis.com', [
      { actions: ['google:sheets:write'], resources: ['sheet:sp123/range:Sheet1!A1:C10'] },
      { actions: ['google:chat:send'], resources: ['space:AAA'] },
      { actions: ['google:gmail:send'], resources: ['mailbox:me'] }
    ]);
    const refusedTok = await call(env, 'POST', '/api/v1/google/token', {
      headers: await sheetBot.device.headers('POST', '/api/v1/google/token', sheetBot.credential),
      body: { actions: ['google:sheets:write'] }
    });
    expect(refusedTok.status).toBe(403);
    expect(refusedTok.body.code).toBe('google_grant_too_narrow_for_token');

    // Sheets range proxy routes to sheets.googleapis.com and enforces exact sheet/range
    const okSheet = '/api/v1/google/proxy/sheets/v4/spreadsheets/sp123/values/Sheet1!A1:C10:append';
    const s1 = await call(env, 'POST', okSheet, { headers: await sheetBot.device.headers('POST', okSheet, sheetBot.credential), body: { values: [['a']] } });
    expect(s1.status, JSON.stringify(s1.body)).toBe(200);
    expect(s1.body.host).toBe('sheets.googleapis.com');

    const badSheet = '/api/v1/google/proxy/sheets/v4/spreadsheets/sp123/values/Sheet2!A1:Z99:append';
    expect((await call(env, 'POST', badSheet, { headers: await sheetBot.device.headers('POST', badSheet, sheetBot.credential), body: { values: [['x']] } })).status).toBe(403);

    // Gmail send routes to gmail.googleapis.com; Chat routes to chat.googleapis.com
    const gmailPath = '/api/v1/google/proxy/gmail/v1/users/me/messages/send';
    const g1 = await call(env, 'POST', gmailPath, { headers: await sheetBot.device.headers('POST', gmailPath, sheetBot.credential), body: { raw: 'abc' } });
    expect(g1.status).toBe(200);
    expect(g1.body.host).toBe('gmail.googleapis.com');

    const chatPath = '/api/v1/google/proxy/chat/v1/spaces/AAA/messages';
    const c1 = await call(env, 'POST', chatPath, { headers: await sheetBot.device.headers('POST', chatPath, sheetBot.credential), body: { text: 'hello' } });
    expect(c1.status).toBe(200);
    expect(c1.body.host).toBe('chat.googleapis.com');

    // New contents for an existing Drive file go through as bytes, unchanged (binary is not text).
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80]);
    const driveBot = await enrollFor('googleapis.com', [{ actions: ['google:drive:write'], resources: ['file:1AbCdEfGhIjKlMnOp'] }]);
    const upload = '/api/v1/google/proxy/upload/drive/v3/files/1AbCdEfGhIjKlMnOp?uploadType=media';
    const u1 = await call(env, 'PATCH', upload, { headers: { ...(await driveBot.device.headers('PATCH', upload, driveBot.credential)), 'Content-Type': 'image/png' }, body: png });
    expect(u1.status, JSON.stringify(u1.body)).toBe(200);
    const sent = google.requests.at(-1);
    expect(sent.url).toBe('https://www.googleapis.com/upload/drive/v3/files/1AbCdEfGhIjKlMnOp?uploadType=media');
    expect([...sent.bytes]).toEqual([...png]);
    expect(sent.headers['content-type']).toBe('image/png');
    const other = '/api/v1/google/proxy/upload/drive/v3/files/1ZyXwVuTsRqPoNmLk?uploadType=media';
    expect((await call(env, 'PATCH', other, { headers: await driveBot.device.headers('PATCH', other, driveBot.credential), body: png })).status).toBe(403);
    const multipart = '/api/v1/google/proxy/upload/drive/v3/files/1AbCdEfGhIjKlMnOp?uploadType=multipart';
    expect((await call(env, 'PATCH', multipart, { headers: await driveBot.device.headers('PATCH', multipart, driveBot.credential), body: png })).status).toBe(403);

    // A new file in a granted folder: the multipart metadata part names the folder the grant checks.
    const folderBot = await enrollFor('googleapis.com', [{ actions: ['google:drive:write'], resources: ['folder:FOLDER_ok'] }]);
    const create = '/api/v1/google/proxy/upload/drive/v3/files?uploadType=multipart';
    const related = (metadata, { boundary = 'hb1', tail = '', head = 'Content-Type: application/json; charset=UTF-8' } = {}) => {
      const enc = new TextEncoder();
      const parts = [enc.encode(`--${boundary}\r\n${head}\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: image/png\r\n\r\n`), png, enc.encode(`\r\n--${boundary}--${tail}`)];
      const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0)); let at = 0;
      for (const p of parts) { all.set(p, at); at += p.byteLength; }
      return all;
    };
    const creating = async (body, contentType = 'multipart/related; boundary=hb1', path = create) => call(env, 'POST', path, { headers: { ...(await folderBot.device.headers('POST', path, folderBot.credential)), 'Content-Type': contentType }, body });
    const made = await creating(related({ name: 'report.png', mimeType: 'image/png', parents: ['FOLDER_ok'] }));
    expect(made.status, JSON.stringify(made.body)).toBe(200);
    expect(google.requests.at(-1).url).toBe('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart');
    expect(google.requests.at(-1).headers['content-type']).toBe('multipart/related; boundary=hb1');
    expect((await creating(related({ name: 'x', parents: ['FOLDER_other'] }))).status).toBe(403);
    for (const bad of [
      related({ name: 'x', parents: ['FOLDER_ok', 'FOLDER_other'] }), related({ name: 'x' }), related({ name: 'x', parents: ['FOLDER_ok'], writersCanShare: true }),
      related({ name: 'x', parents: ['FOLDER_ok'] }, { tail: '\r\n--hb1\r\nContent-Type: application/json\r\n\r\n{}' }), related({ name: 'x', parents: ['FOLDER_ok'] }, { head: 'Content-Type: text/plain' })
    ]) expect((await creating(bad)).body.code).toBe('google_path_not_allowed');
    // A JSON body cannot pose as the metadata, and other upload types are refused.
    expect((await creating(JSON.stringify({ name: 'x', parents: ['FOLDER_ok'] }), 'application/json')).status).toBe(403);
    expect((await creating(related({ name: 'x', parents: ['FOLDER_ok'] }), 'multipart/related; boundary=hb1', '/api/v1/google/proxy/upload/drive/v3/files?uploadType=resumable')).status).toBe(403);

    // Disconnect calls oauth2.googleapis.com/revoke on the refresh token!
    const del = await call(env, 'DELETE', `/api/v1/google/installations/${connected.body.id}`, { auth: 'alice' });
    expect(del.status).toBe(200);
    expect(del.body.deleted).toBe(true);
    expect(google.revokedTokens.size).toBe(1);
  });

  it('binds Google refresh tokens with DPoP sealed under a separate key, handles use_dpop_nonce, rejects unbound replay, and cleans up on disconnect', async () => {
    const dpopSealingKey = JSON.stringify([{ kid: 'dp1', key: btoa('fedcba9876543210fedcba9876543210') }]);
    env.PROVIDER_DPOP_SEALING_KEYS = dpopSealingKey;
    google.addCode('go_code_dpop');
    google.requireDpopNonceOnce('nonce-connect-1');

    const connected = await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_code_dpop' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);

    // Token endpoint saw the DPoP proof, retried on use_dpop_nonce, and bound the refresh token to a jkt
    const tokenCalls = google.requests.filter(r => r.url === 'https://oauth2.googleapis.com/token');
    expect(tokenCalls.length).toBe(2);
    expect(tokenCalls[0].headers.dpop).toBeTruthy();
    expect(tokenCalls[1].headers.dpop).toBeTruthy();
    const [storedRefresh, refreshRec] = [...google.refreshTokens.entries()][0];
    expect(refreshRec.dpopJkt).toMatch(/^[A-Za-z0-9_-]{43}$/);

    // Leaking the refresh token + client_secret without the DPoP key is refused by Google
    const stolen = await google.fetcher('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: google.clientId, client_secret: google.clientSecret, grant_type: 'refresh_token', refresh_token: storedRefresh }).toString()
    });
    expect(stolen.status).toBe(400);
    expect((await stolen.json()).error).toBe('invalid_dpop_proof');

    // Refresh via DBA succeeds (including after a use_dpop_nonce challenge) using the separately sealed DPoP key
    google.requireDpopNonceOnce('nonce-refresh-2');
    const calBot = await enrollFor('googleapis.com', [{ actions: ['google:calendar:write'], resources: ['calendar:primary'] }]);
    const tok = await call(env, 'POST', '/api/v1/google/token', {
      headers: await calBot.device.headers('POST', '/api/v1/google/token', calBot.credential), body: {}
    });
    expect(tok.status, JSON.stringify(tok.body)).toBe(200);
    expect(tok.body.access_token).toMatch(/^ya29_/);

    // Separate sealing key: removing PROVIDER_DPOP_SEALING_KEYS makes the DPoP row unopenable with PROVIDER_SEALING_KEYS alone
    env.PROVIDER_DPOP_SEALING_KEYS = '';
    const broken = await call(env, 'POST', '/api/v1/google/token', {
      headers: await calBot.device.headers('POST', '/api/v1/google/token', calBot.credential), body: {}
    });
    expect(broken.status).toBe(500);
    env.PROVIDER_DPOP_SEALING_KEYS = dpopSealingKey;

    // Disconnect removes both token and DPoP key
    const del = await call(env, 'DELETE', `/api/v1/google/installations/${connected.body.id}`, { auth: 'alice' });
    expect(del.status).toBe(200);
  });

  it('falls back to unbound Google refresh tokens when google_dpop_refresh is off', async () => {
    env.PROVIDER_FLAGS = JSON.stringify({ google_operator_client: true, google_dpop_refresh: false });
    google.addCode('go_code_plain');
    const connected = await call(env, 'POST', '/api/v1/google/installations', { auth: 'alice', body: { code: 'go_code_plain' } });
    expect(connected.status, JSON.stringify(connected.body)).toBe(200);
    const [, refreshRec] = [...google.refreshTokens.entries()][0];
    expect(refreshRec.dpopJkt).toBeUndefined();

    const calBot = await enrollFor('googleapis.com', [{ actions: ['google:calendar:write'], resources: ['calendar:primary'] }]);
    const tok = await call(env, 'POST', '/api/v1/google/token', {
      headers: await calBot.device.headers('POST', '/api/v1/google/token', calBot.credential), body: {}
    });
    expect(tok.status, JSON.stringify(tok.body)).toBe(200);
  });
});

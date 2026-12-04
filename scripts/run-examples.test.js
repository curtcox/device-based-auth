// Docs examples without a server (B18 DX3): each loads, its transcript is redacted, and Preview
// (the cells run against the recorded transcript, as signed-out readers see them) reproduces the
// recorded output exactly. scripts/run-examples.mjs checks them against a live local server.
import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { exampleDirs, loadExample } from '../packages/docs-kit/node/index.mjs';
import { stateKey } from '../packages/docs-kit/node/harness.mjs';
import { transcriptFetch, secretShaped, createRedactor } from '../packages/docs-kit/src/transcript.js';
import { runHttpCell, createPricedFetch, operationMatcher, substitute, httpForms, fillTemplate, siblingManifest } from '../packages/docs-kit/src/runner-core.js';
import { appManifest } from '../packages/browser-sdk/app-manifest.js';
import { handoffProblems } from '../packages/docs-kit/node/examples.mjs';
import { splitPrefill } from '../frontend/js/dashboard-prefill.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const SITES = { dba: 'https://devicebasedauth.org', hashbin: 'https://hashbin.org', cronly: 'https://cronly.org', subetha: 'https://subetha.us' };

describe('docs examples', () => {
  for (const dir of exampleDirs(join(ROOT, 'docs/examples'))) {
    const example = loadExample(dir, 'dba');
    it(`${example.slug}: has a redacted transcript`, () => {
      expect(example.transcript, 'run npm run test:examples -- --write').toBeTruthy();
      expect(secretShaped(JSON.stringify(example.transcript))).toBeNull();
      expect(example.transcript.spent_microdollars).toBeLessThanOrEqual(example.meta.cost);
    });
    it(`${example.slug}: Preview reproduces the recorded output`, async () => {
      const output = []; const state = {};
      const fetcher = transcriptFetch(example.transcript);
      const ctx = { fetch: fetcher, sites: SITES, dba: example.transcript.dba, state, log: (...v) => output.push(v.map(x => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ')), show: (kind, data) => output.push(`[${kind}] ${JSON.stringify(data)}`) };
      for (const cell of example.steps) {
        if (cell.language === 'http') { const result = await runHttpCell(cell.source, { state, sites: SITES, dba: ctx.dba }, fetcher); state[stateKey(cell.name)] = result.body; output.push(`${cell.file}: ${result.status}`); }
        else await (await import(pathToFileURL(join(dir, 'steps', cell.file)).href)).run(ctx);
      }
      expect(output).toEqual(example.transcript.output);
    });
  }
});

describe('runner core', () => {
  const operations = [{ id: 'dba:op/post_api_v1_token', method: 'POST', path: '/api/v1/token', billable: 'dba:price/token', origin: SITES.dba }, { id: 'dba:op/get_api_v1_credentials_cid', method: 'GET', path: '/api/v1/credentials/{cid}', origin: SITES.dba }, { id: 'dba:op/get_api_v1_credentials_self', method: 'GET', path: '/api/v1/credentials/self', origin: SITES.dba }];
  const operationFor = operationMatcher(operations);
  it('matches operations by method and template, literal paths first', () => {
    expect(operationFor('GET', `${SITES.dba}/api/v1/credentials/crd_X`).id).toBe('dba:op/get_api_v1_credentials_cid');
    expect(operationFor('GET', `${SITES.dba}/api/v1/credentials/self`).id).toBe('dba:op/get_api_v1_credentials_self');
    expect(operationFor('GET', `${SITES.hashbin}/api/v1/credentials/x`)).toBeNull();
  });
  const server = log => async request => {
    log.push(`${request.method} ${request.url} ${request.headers.get('Idempotency-Key') || ''}`.trim());
    if (request.url.includes('dry_run=1')) return Response.json({ dry_run: true, price_microdollars: 9, balance_microdollars: 100 });
    return Response.json({ ok: true }, { headers: { 'X-DBA-Cost-Microdollars': '9' } });
  };
  const options = (log, confirm) => ({ origins: [SITES.dba], send: server(log), authorize: async () => ({ Authorization: 'DBA x' }), operationFor, confirm, idempotencyKey: () => 'k1' });
  it('quotes a billable call, waits for confirmation, then sends it once with an idempotency key', async () => {
    const log = []; const quotes = [];
    const priced = createPricedFetch(options(log, async quote => { quotes.push(quote); return true; }));
    await priced.fetch(`${SITES.dba}/api/v1/token`, { method: 'POST', body: '{}' });
    expect(log).toEqual([`POST ${SITES.dba}/api/v1/token?dry_run=1`, `POST ${SITES.dba}/api/v1/token k1`]);
    expect(quotes[0]).toMatchObject({ operation: 'dba:op/post_api_v1_token', price_microdollars: 9, balance_microdollars: 100 });
    expect(priced.totals().spent[SITES.dba]).toBe(9);
  });
  it('sends nothing when the reader refuses, and refuses other hosts', async () => {
    const log = [];
    const priced = createPricedFetch(options(log, async () => false));
    await expect(priced.fetch(`${SITES.dba}/api/v1/token`, { method: 'POST' })).rejects.toMatchObject({ code: 'not_confirmed' });
    expect(log).toEqual([`POST ${SITES.dba}/api/v1/token?dry_run=1`]);
    await expect(priced.fetch('https://evil.example/x')).rejects.toMatchObject({ code: 'host_not_allowed' });
    expect(log).toHaveLength(1);
  });
  it('stops a run on 402 and after the request limit', async () => {
    const send = async () => Response.json({ code: 'insufficient_balance', deposit_url: 'https://devicebasedauth.org/app.html#billing' }, { status: 402 });
    const priced = createPricedFetch({ ...options([], async () => true), send, requestLimit: 2 });
    await expect(priced.fetch(`${SITES.dba}/api/v1/whoami`)).rejects.toMatchObject({ code: 'insufficient_balance', deposit_url: 'https://devicebasedauth.org/app.html#billing' });
    await expect(priced.fetch(`${SITES.dba}/api/v1/whoami`)).rejects.toMatchObject({ code: 'insufficient_balance' });
    await expect(priced.fetch(`${SITES.dba}/api/v1/whoami`)).rejects.toMatchObject({ code: 'request_limit' });
  });
  it('spends the run allowance without asking, then asks', async () => {
    let asked = 0;
    const priced = createPricedFetch({ ...options([], async () => { asked += 1; return true; }), allowance: 10 });
    await priced.fetch(`${SITES.dba}/api/v1/token`, { method: 'POST' });
    await priced.fetch(`${SITES.dba}/api/v1/token`, { method: 'POST' });
    expect(asked).toBe(1);
  });
  it('answers a DPoP nonce challenge once', async () => {
    const nonces = [];
    let first = true;
    const send = async () => { if (first) { first = false; return Response.json({ code: 'use_dpop_nonce', dpop_nonce: 'n1' }, { status: 401 }); } return Response.json({}); };
    const priced = createPricedFetch({ ...options([], async () => true), send, authorize: async (method, url, { nonce }) => { nonces.push(nonce); return {}; } });
    expect((await priced.fetch(`${SITES.dba}/api/v1/whoami`)).status).toBe(200);
    expect(nonces).toEqual([undefined, 'n1']);
  });
  it('substitutes cell variables and shows copyable forms', () => {
    expect(substitute('{{sites.dba}}/x/{{state.a.b}}', { sites: SITES, state: { a: { b: 'crd_1' } } })).toBe('https://devicebasedauth.org/x/crd_1');
    expect(() => substitute('{{state.nope}}', { state: {} })).toThrow(/not set/);
    const forms = httpForms("POST https://devicebasedauth.org/api/v1/token\nContent-Type: application/json\n\n{\"audience\":\"it's\"}");
    expect(forms.curl).toBe("dba curl -X POST -H 'Content-Type: application/json' --data '{\"audience\":\"it'\\''s\"}' 'https://devicebasedauth.org/api/v1/token'");
  });
  it('redacts ids stably and keeps lower-case words', () => {
    const redactor = createRedactor({ 'http://localhost:8791': SITES.dba });
    expect(redactor.value({ cid: 'crd_K3J8P1W6ZQ', jti: 'crd_K3J8P1W6ZQ.2', code: 'gate_webhook', url: 'http://localhost:8791/status/v1/lists/7', exp: 1795017600 }))
      .toEqual({ cid: 'crd_EXAMPLE0001', jti: 'crd_EXAMPLE0001.2', code: 'gate_webhook', url: 'https://devicebasedauth.org/status/v1/lists/0', exp: 1800000000 });
  });
  it('redacts base64url values that start or end with a dash', () => {
    const thumbprint = '-CiB3mIBautF9Y6QEfoD7qU175hKPD304_Se-C9k8zg';
    const jws = `eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ4In0.${'a'.repeat(40)}-`;
    expect(createRedactor().value({ thumbprint, end: `${thumbprint.slice(1)}-`, jws })).toEqual({ thumbprint: '<secret>', end: '<secret>', jws: '<signed-jwt>' });
  });
  it('fixes every *_at time and redacts event ids and UUIDs stably', () => {
    const id = '237e445f-61f9-4852-9278-b0904bd9bed5';
    expect(createRedactor().value({ last_issued_at: 1796409177055, seen_at: 1796409177, id, again: `x ${id}`, other: 'b0904bd9-61f9-4852-9278-237e445f0000', evt: 'evt_H3TEJZ2V8N' }))
      .toEqual({ last_issued_at: 1800000000000, seen_at: 1800000000, id: '00000000-0000-0000-0000-000000000001', again: 'x 00000000-0000-0000-0000-000000000001', other: '00000000-0000-0000-0000-000000000002', evt: 'evt_EXAMPLE0001' });
  });
  it('redacts JSON inside strings, as MCP tool results carry it', () => {
    const text = JSON.stringify({ cid: 'crd_K3J8P1W6ZQ', exp: 1798999519 });
    expect(createRedactor().value({ content: [{ type: 'text', text }, { type: 'text', text: '[not json' }] }))
      .toEqual({ content: [{ type: 'text', text: '{"cid":"crd_EXAMPLE0001","exp":1800000000}' }, { type: 'text', text: '[not json' }] });
  });
  it('fixes ISO date-times', () => {
    expect(createRedactor().value({ as_of: '2026-12-04T14:56:51.220Z', at: '2026-12-04T14:56:51Z' })).toEqual({ as_of: '2027-01-15T08:00:00.000Z', at: '2027-01-15T08:00:00Z' });
  });
  it('fixes calendar periods, which change with the day the run happens', () => {
    expect(createRedactor().value({ month: { period: '2026-12' }, today: { period: '2026-12-04' }, version: '1.0' }))
      .toEqual({ month: { period: '2027-01' }, today: { period: '2027-01-15' }, version: '1.0' });
  });
});

describe('dashboard handoffs', () => {
  const handoff = { after: 0, title: 'Add it', page: '/app.html#gates', form: 'gate-webhook-form', fields: { url: '{{state.gate.url}}', public_jwk: '{{state.gate.jwk}}' }, api: { method: 'POST', path: '/api/v1/gates', body: { kind: 'webhook', public_jwk: '{{state.gate.jwk}}' } } };
  it('fills templates, keeping a whole-template value as it is', () => {
    const scope = { state: { gate: { url: 'https://a.example', jwk: { kty: 'EC' } } } };
    expect(fillTemplate(handoff.api.body, scope)).toEqual({ kind: 'webhook', public_jwk: { kty: 'EC' } });
    expect(fillTemplate({ note: 'at {{state.gate.url}}/x' }, scope)).toEqual({ note: 'at https://a.example/x' });
    expect(() => fillTemplate('{{state.missing}}', scope)).toThrow(/not set/);
  });
  it('checks handoffs: a later step reads the result back, the page, form, fields and API call', () => {
    expect(handoffProblems('x', [handoff], 2)).toEqual([]);
    expect(handoffProblems('x', [handoff], 1)).toHaveLength(1);
    expect(handoffProblems('x', [{ ...handoff, page: 'https://evil.example/' }], 2)[0]).toMatch(/page/);
    expect(handoffProblems('x', [{ ...handoff, fields: { a: { nested: true } } }], 2)[0]).toMatch(/fields/);
    expect(handoffProblems('x', [{ ...handoff, api: { method: 'GET', path: '/api/v1/gates' } }], 2)[0]).toMatch(/api/);
  });
  it('reads a prefill only for a listed form on its own page', () => {
    const raw = form => `gates&prefill=${encodeURIComponent(JSON.stringify({ form, fields: { url: 'https://a.example' } }))}`;
    expect(splitPrefill(raw('gate-webhook-form'))).toEqual({ route: 'gates', prefill: { form: 'gate-webhook-form', fields: { url: 'https://a.example' } } });
    expect(splitPrefill(raw('sign-in-gates-form'))).toEqual({ route: 'gates', prefill: null });
    expect(splitPrefill(raw('gate-device-form')).prefill.form).toBe('gate-device-form');
    expect(splitPrefill(raw('gate-webhook-form').replace('gates', 'tokens')).prefill).toBeNull();
    expect(splitPrefill('gates&prefill=%7Bnot json')).toEqual({ route: 'gates', prefill: null });
    expect(splitPrefill('credential/crd_X')).toEqual({ route: 'credential/crd_X', prefill: null });
  });
});

describe('the runner\'s sibling credential', () => {
  it('asks with a composite app manifest the server accepts: one grant per site, no wildcards, the D38 budgets', () => {
    const example = { site_grants: { hashbin: [{ actions: ['hashbin:content:write'] }, { actions: ['hashbin:content:read', 'hashbin:content:write'] }], subetha: [{ actions: ['subetha:publish'] }] } };
    const manifest = siblingManifest(example, 'https://dba-run.dev', { hashbin: 'hashbin.org', subetha: 'subetha.us' });
    expect(manifest.grants).toEqual([{ aud: 'hashbin.org', actions: ['hashbin:content:read', 'hashbin:content:write'], budget_usd_per_month: 0.5 }, { aud: 'subetha.us', actions: ['subetha:publish'], budget_usd_per_month: 0.5 }]);
    const accepted = appManifest(manifest, 'https://dba-run.dev');
    expect(accepted.grants.map(grant => [grant.actions, grant.limits.spend_usd_per_month])).toEqual([[['hashbin:content:read', 'hashbin:content:write'], 0.5], [['subetha:publish'], 0.5]]);
    // The shape the runner used to send is refused.
    expect(() => appManifest({ format: 'dba_app:1', name: 'x', origins: ['https://dba-run.dev'], purpose: 'x', grants: { 'hashbin.org': { actions: ['hashbin:content:write'], budget_usd_per_month: 0.5 } }, budget_usd_per_month: 1 }, 'https://dba-run.dev')).toThrow();
  });
});

